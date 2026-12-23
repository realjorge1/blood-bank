/**
 * Seeding.
 *
 * Seeds REFERENCE DATA only — the permission catalogue, the system roles, and
 * a facility's starting catalogues of products, assays and reason codes.
 *
 * It does NOT fabricate donors, donations, units, patients or requests. That is
 * a deliberate rule, not an omission: a development database containing
 * plausible-looking clinical records is a database someone will eventually
 * screenshot, demo from, or mistake for real. Where test fixtures are needed
 * they live in the test suite, are obviously synthetic, and never persist.
 *
 * The permission and role sync is idempotent and authoritative: it reconciles
 * the database to `@haemos/contracts`, which is itself kept in step with
 * docs/02-roles-and-permissions.md by test.
 */

import { Client } from 'pg';
import { PERMISSIONS, ROLES, validateRoleCatalogue } from '@haemos/contracts';
import { isMainModule } from '../../core/is-main.js';

export interface SeedOptions {
  readonly databaseUrl: string;
  /** Also seed a starter facility with catalogues. */
  readonly withFacility?: { code: string; name: string; dinPrefix: string };
  /** Also seed one development user per role, for DEV_AUTH_STUB. Never in production. */
  readonly withDevUsers?: boolean;
  readonly log?: (message: string) => void;
}

/**
 * The minimum query surface the seeder needs.
 *
 * Declared as an interface rather than taking a `pg.Client` so the seeder can
 * run against PGlite in the test suite. That means the SQL below — including
 * the `ON CONFLICT` clauses that target expression indexes, which are easy to
 * get subtly wrong — is executed and verified in CI rather than first exercised
 * against a real database on someone's deployment day.
 */
export interface SeedClient {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

export interface SeedWithOptions {
  readonly withFacility?: { code: string; name: string; dinPrefix: string };
  /**
   * Seed one development user per role, for use with DEV_AUTH_STUB.
   *
   * Off by default and refused in production. These are NOT clinical records —
   * they are staff accounts with no password, usable only through the
   * development identity stub.
   */
  readonly withDevUsers?: boolean;
  readonly log?: (message: string) => void;
}

/** Seed through an existing connection. Assumes the caller manages the transaction. */
export async function seedWith(client: SeedClient, options: SeedWithOptions = {}): Promise<void> {
  const log = options.log ?? ((message: string) => process.stdout.write(`${message}\n`));

  // Refuse to seed a catalogue that does not satisfy its own invariants.
  validateRoleCatalogue();

  await seedPermissions(client, log);
  await seedRoles(client, log);

  if (options.withFacility !== undefined) {
    await seedFacility(client, options.withFacility, log);
  }

  if (options.withDevUsers === true) {
    await seedDevUsers(client, log);
  }
}

export async function seed(options: SeedOptions): Promise<void> {
  const log = options.log ?? ((message: string) => process.stdout.write(`${message}\n`));
  const client = new Client({ connectionString: options.databaseUrl });
  await client.connect();

  try {
    await client.query('BEGIN');
    // Seeding runs as a platform principal, which bypasses facility scoping.
    await client.query("SELECT set_config('app.current_audience', 'system', true)");

    await seedWith(client, {
      ...(options.withFacility !== undefined ? { withFacility: options.withFacility } : {}),
      ...(options.withDevUsers !== undefined ? { withDevUsers: options.withDevUsers } : {}),
      log,
    });

    await client.query('COMMIT');
    log('seed complete');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

async function seedPermissions(client: SeedClient, log: (m: string) => void): Promise<void> {
  for (const permission of PERMISSIONS) {
    await client.query(
      `INSERT INTO permissions
         (key, resource, action, qualifier, description,
          is_clinical, needs_reason, needs_second_actor)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (key) DO UPDATE SET
         resource = EXCLUDED.resource,
         action = EXCLUDED.action,
         qualifier = EXCLUDED.qualifier,
         description = EXCLUDED.description,
         is_clinical = EXCLUDED.is_clinical,
         needs_reason = EXCLUDED.needs_reason,
         needs_second_actor = EXCLUDED.needs_second_actor`,
      [
        permission.key,
        permission.resource,
        permission.action,
        permission.qualifier ?? null,
        permission.description,
        permission.clinical === true,
        permission.reason === true,
        permission.secondActor === true,
      ],
    );
  }

  log(`permissions: ${String(PERMISSIONS.length)} reconciled`);
}

async function seedRoles(client: SeedClient, log: (m: string) => void): Promise<void> {
  for (const role of ROLES) {
    const result = await client.query<{ id: string }>(
      `INSERT INTO roles
         (key, name, description, audience, is_system, is_global,
          requires_mfa, session_idle_minutes)
       VALUES ($1, $2, $3, $4, true, $5, $6, $7)
       ON CONFLICT (key) DO UPDATE SET
         name = EXCLUDED.name,
         description = EXCLUDED.description,
         audience = EXCLUDED.audience,
         is_global = EXCLUDED.is_global,
         requires_mfa = EXCLUDED.requires_mfa,
         session_idle_minutes = EXCLUDED.session_idle_minutes
       RETURNING id`,
      [
        role.key,
        role.name,
        role.description,
        role.audience,
        role.isGlobal,
        role.requiresMfa,
        role.sessionIdleMinutes,
      ],
    );

    const roleId = result.rows[0]?.id;
    if (roleId === undefined) throw new Error(`failed to upsert role ${role.key}`);

    // Reconcile grants exactly: a permission removed from the catalogue must be
    // removed from the database too, or a revoked authority would silently
    // persist in a long-lived environment.
    const desired = [
      ...role.grants.map((key) => ({ key, mode: 'grant' })),
      ...(role.elevations ?? []).map((key) => ({ key, mode: 'elevation' })),
    ];

    await client.query('DELETE FROM role_permissions WHERE role_id = $1', [roleId]);

    for (const grant of desired) {
      await client.query(
        `INSERT INTO role_permissions (role_id, permission_key, grant_mode)
         VALUES ($1, $2, $3)`,
        [roleId, grant.key, grant.mode],
      );
    }
  }

  log(`roles: ${String(ROLES.length)} reconciled`);
}

/**
 * Reference catalogues for a facility.
 *
 * Shelf lives and storage temperatures below follow widely used transfusion
 * practice, but they are CLINICAL SAFETY PARAMETERS and must be confirmed
 * against the facility's own validated SOPs and the applicable national
 * standard before the facility goes live. See OD-05 in the open decisions log.
 */
async function seedFacility(
  client: SeedClient,
  facility: { code: string; name: string; dinPrefix: string },
  log: (m: string) => void,
): Promise<void> {
  const result = await client.query<{ id: string }>(
    `INSERT INTO facilities (code, name, din_prefix)
     VALUES ($1, $2, $3)
     ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [facility.code, facility.name, facility.dinPrefix],
  );

  const facilityId = result.rows[0]?.id;
  if (facilityId === undefined) throw new Error('failed to upsert facility');

  // --- Component catalogue -------------------------------------------------
  const products: Array<{
    code: string;
    name: string;
    component: string;
    shelfLifeHours: number;
    anchor: string;
    tempMin: number;
    tempMax: number;
    volume: number;
    maxOut: number | null;
  }> = [
    // 35 days in CPDA-1 / SAGM, measured from collection.
    {
      code: 'WB',
      name: 'Whole blood',
      component: 'whole_blood',
      shelfLifeHours: 840,
      anchor: 'collection',
      tempMin: 2,
      tempMax: 6,
      volume: 450,
      maxOut: 30,
    },
    {
      code: 'RBC',
      name: 'Red cells',
      component: 'red_cells',
      shelfLifeHours: 840,
      anchor: 'collection',
      tempMin: 2,
      tempMax: 6,
      volume: 280,
      maxOut: 30,
    },
    {
      code: 'RBCLR',
      name: 'Red cells, leucodepleted',
      component: 'red_cells',
      shelfLifeHours: 840,
      anchor: 'collection',
      tempMin: 2,
      tempMax: 6,
      volume: 280,
      maxOut: 30,
    },
    // Irradiation shortens red cell shelf life to 14 days from irradiation.
    {
      code: 'RBCIRR',
      name: 'Red cells, irradiated',
      component: 'red_cells',
      shelfLifeHours: 336,
      anchor: 'irradiation',
      tempMin: 2,
      tempMax: 6,
      volume: 280,
      maxOut: 30,
    },
    // Platelets: 5 days, room temperature, agitated. The shortest shelf life in
    // the inventory and the main driver of wastage.
    {
      code: 'PLT',
      name: 'Platelet concentrate',
      component: 'platelets',
      shelfLifeHours: 120,
      anchor: 'collection',
      tempMin: 20,
      tempMax: 24,
      volume: 60,
      maxOut: 30,
    },
    {
      code: 'PLTAPH',
      name: 'Platelets, apheresis',
      component: 'platelets',
      shelfLifeHours: 120,
      anchor: 'collection',
      tempMin: 20,
      tempMax: 24,
      volume: 250,
      maxOut: 30,
    },
    // Frozen plasma: 1 year at -25 C or below, from collection.
    {
      code: 'FFP',
      name: 'Fresh frozen plasma',
      component: 'plasma',
      shelfLifeHours: 8760,
      anchor: 'collection',
      tempMin: -40,
      tempMax: -25,
      volume: 220,
      maxOut: null,
    },
    // Thawed plasma: 24 hours at 2-6 C, from thawing (recorded as processing).
    {
      code: 'FFPTHW',
      name: 'Plasma, thawed',
      component: 'plasma',
      shelfLifeHours: 24,
      anchor: 'processing',
      tempMin: 2,
      tempMax: 6,
      volume: 220,
      maxOut: 30,
    },
    {
      code: 'CRYO',
      name: 'Cryoprecipitate',
      component: 'cryoprecipitate',
      shelfLifeHours: 8760,
      anchor: 'collection',
      tempMin: -40,
      tempMax: -25,
      volume: 30,
      maxOut: null,
    },
  ];

  for (const product of products) {
    await client.query(
      `INSERT INTO blood_products
         (facility_id, code, name, component, shelf_life_hours, expiry_anchor,
          storage_temp_min_c, storage_temp_max_c, nominal_volume_ml, max_time_out_minutes)
       VALUES ($1, $2, $3, $4::component_class, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (facility_id, code) DO NOTHING`,
      [
        facilityId,
        product.code,
        product.name,
        product.component,
        product.shelfLifeHours,
        product.anchor,
        product.tempMin,
        product.tempMax,
        product.volume,
        product.maxOut,
      ],
    );
  }

  // --- Mandatory test panel ------------------------------------------------
  // The minimum panel named in FR-TST-03. The exact panel for a jurisdiction
  // must be confirmed before go-live (OD-04).
  const assays: Array<{ code: string; name: string; category: string; mandatory: boolean }> = [
    { code: 'ABO_RH', name: 'ABO/Rh grouping', category: 'abo_rh_grouping', mandatory: true },
    {
      code: 'HIV_AG_AB',
      name: 'HIV antigen/antibody',
      category: 'infectious_marker',
      mandatory: true,
    },
    {
      code: 'HBSAG',
      name: 'Hepatitis B surface antigen',
      category: 'infectious_marker',
      mandatory: true,
    },
    {
      code: 'HCV_AB',
      name: 'Hepatitis C antibody',
      category: 'infectious_marker',
      mandatory: true,
    },
    {
      code: 'SYPHILIS',
      name: 'Syphilis (treponemal)',
      category: 'infectious_marker',
      mandatory: true,
    },
    { code: 'MALARIA', name: 'Malaria antigen', category: 'infectious_marker', mandatory: true },
    { code: 'AB_SCREEN', name: 'Antibody screen', category: 'antibody_screen', mandatory: false },
  ];

  for (const assay of assays) {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO test_definitions
         (facility_id, code, name, category, subject_kind,
          is_mandatory_for_release, requires_verification)
       VALUES ($1, $2, $3, $4::test_category, 'donation', $5, true)
       ON CONFLICT (facility_id, code) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [facilityId, assay.code, assay.name, assay.category, assay.mandatory],
    );

    const testId = inserted.rows[0]?.id;
    if (testId === undefined || !assay.mandatory) continue;

    for (const kind of [
      'whole_blood',
      'apheresis_platelet',
      'apheresis_plasma',
      'apheresis_red_cell',
    ]) {
      await client.query(
        `INSERT INTO test_panel_members (facility_id, test_definition_id, donation_kind)
         VALUES ($1, $2, $3::donation_kind)
         ON CONFLICT DO NOTHING`,
        [facilityId, testId, kind],
      );
    }
  }

  // --- Confirmatory grouping on a received unit ----------------------------
  // Subject is the unit, not a donation: an external unit has no donation here
  // (ADR-0009). This is the assay the external release gate looks for, and it
  // is matched by category and subject rather than by this code, so a facility
  // may rename it. It is deliberately NOT a test_panel_members row — the panel
  // is keyed by donation_kind and describes donation testing.
  //
  // Whether a confirmatory group is mandatory is per-facility
  // (facilities.external_group_confirmation_required, default true) and the
  // policy question is OD-13.
  await client.query(
    `INSERT INTO test_definitions
       (facility_id, code, name, category, subject_kind,
        is_mandatory_for_release, requires_verification)
     VALUES ($1, 'ABO_RH_CONFIRM', 'ABO/Rh confirmatory group on received unit',
             'abo_rh_grouping', 'unit', false, true)
     ON CONFLICT (facility_id, code) DO UPDATE SET name = EXCLUDED.name`,
    [facilityId],
  );

  // --- Reason codes --------------------------------------------------------
  // Shared across facilities (facility_id NULL) so reporting is comparable.
  const reasons: Array<{
    domain: string;
    code: string;
    label: string;
    deferralKind?: string;
    deferralDays?: number;
    wastage?: string;
  }> = [
    {
      domain: 'donor_deferral',
      code: 'LOW_HB',
      label: 'Haemoglobin below threshold',
      deferralKind: 'temporary',
      deferralDays: 90,
    },
    {
      domain: 'donor_deferral',
      code: 'RECENT_ILLNESS',
      label: 'Recent illness or infection',
      deferralKind: 'temporary',
      deferralDays: 14,
    },
    {
      domain: 'donor_deferral',
      code: 'RECENT_DONATION',
      label: 'Minimum interval not met',
      deferralKind: 'temporary',
      deferralDays: 56,
    },
    {
      domain: 'donor_deferral',
      code: 'MEDICATION',
      label: 'Medication requiring deferral',
      deferralKind: 'temporary',
      deferralDays: 30,
    },
    {
      domain: 'donor_deferral',
      code: 'REACTIVE_MARKER',
      label: 'Reactive infectious marker',
      deferralKind: 'permanent',
    },
    {
      domain: 'donor_deferral',
      code: 'MEDICAL_HISTORY',
      label: 'Permanent medical exclusion',
      deferralKind: 'permanent',
    },

    {
      domain: 'donation_discard',
      code: 'SHORT_DRAW',
      label: 'Short draw / under-collection',
      wastage: 'collection',
    },
    { domain: 'donation_discard', code: 'CLOTTED', label: 'Clotted unit', wastage: 'collection' },
    {
      domain: 'donation_discard',
      code: 'FAILED_VENEPUNCTURE',
      label: 'Failed venepuncture',
      wastage: 'collection',
    },
    {
      domain: 'donation_discard',
      code: 'DONOR_REACTION',
      label: 'Collection stopped: donor reaction',
      wastage: 'collection',
    },

    { domain: 'unit_discard', code: 'EXPIRED', label: 'Reached expiry', wastage: 'expiry' },
    {
      domain: 'unit_discard',
      code: 'REACTIVE_SCREENING',
      label: 'Reactive mandatory screening',
      wastage: 'testing',
    },
    {
      domain: 'unit_discard',
      code: 'GROUP_DISCREPANCY',
      label: 'Unresolved grouping discrepancy',
      wastage: 'testing',
    },
    { domain: 'unit_discard', code: 'COLD_CHAIN', label: 'Cold chain breach', wastage: 'storage' },
    { domain: 'unit_discard', code: 'HAEMOLYSIS', label: 'Visible haemolysis', wastage: 'quality' },
    { domain: 'unit_discard', code: 'LEAK', label: 'Leaking or damaged bag', wastage: 'handling' },
    { domain: 'unit_discard', code: 'LABEL_ERROR', label: 'Labelling error', wastage: 'handling' },
    {
      domain: 'unit_discard',
      code: 'QUALITY_FAIL',
      label: 'Failed quality specification',
      wastage: 'quality',
    },

    {
      domain: 'return_discard',
      code: 'TIME_OUT_EXCEEDED',
      label: 'Time out of storage exceeded',
      wastage: 'issue',
    },
    {
      domain: 'return_discard',
      code: 'SEGMENT_BROKEN',
      label: 'Segment or seal not intact',
      wastage: 'issue',
    },

    { domain: 'request_rejection', code: 'NO_SAMPLE', label: 'No valid patient sample' },
    {
      domain: 'request_rejection',
      code: 'INCOMPLETE_DETAILS',
      label: 'Incomplete request details',
    },
    {
      domain: 'request_rejection',
      code: 'HOSPITAL_SUSPENDED',
      label: 'Requesting hospital suspended',
    },
    {
      domain: 'request_rejection',
      code: 'NOT_INDICATED',
      label: 'Clinical indication not supported',
    },

    { domain: 'request_cancellation', code: 'PATIENT_IMPROVED', label: 'No longer required' },
    { domain: 'request_cancellation', code: 'PATIENT_TRANSFERRED', label: 'Patient transferred' },
    { domain: 'request_cancellation', code: 'PATIENT_DIED', label: 'Patient died' },
    { domain: 'request_cancellation', code: 'DUPLICATE', label: 'Duplicate request' },

    { domain: 'sample_rejection', code: 'UNLABELLED', label: 'Sample unlabelled or mislabelled' },
    { domain: 'sample_rejection', code: 'INSUFFICIENT', label: 'Insufficient volume' },
    { domain: 'sample_rejection', code: 'HAEMOLYSED', label: 'Haemolysed sample' },
    { domain: 'sample_rejection', code: 'WRONG_TUBE', label: 'Wrong tube type' },
    {
      domain: 'sample_rejection',
      code: 'DETAILS_MISMATCH',
      label: 'Sample details do not match the request',
    },

    { domain: 'override', code: 'CLINICAL_URGENCY', label: 'Clinical urgency' },
    { domain: 'override', code: 'STAFF_UNAVAILABLE', label: 'Required staff unavailable' },
    {
      domain: 'override',
      code: 'SYSTEM_UNAVAILABLE',
      label: 'System unavailable; retrospective entry',
    },

    { domain: 'count_variance', code: 'MISFILED', label: 'Unit misfiled in another location' },
    {
      domain: 'count_variance',
      code: 'UNRECORDED_MOVEMENT',
      label: 'Movement not recorded at the time',
    },
    { domain: 'count_variance', code: 'NOT_FOUND', label: 'Unit not found; investigation opened' },

    { domain: 'recall', code: 'DONOR_LOOKBACK', label: 'Donor look-back triggered' },
    { domain: 'recall', code: 'REAGENT_LOT', label: 'Reagent lot withdrawn' },
    { domain: 'recall', code: 'EQUIPMENT_FAULT', label: 'Equipment fault identified' },
  ];

  for (const reason of reasons) {
    await client.query(
      `INSERT INTO reason_codes
         (facility_id, domain, code, label, deferral_kind, deferral_days,
          wastage_category, requires_detail)
       VALUES (NULL, $1, $2, $3, $4::deferral_kind, $5, $6, $7)
       ON CONFLICT (COALESCE(facility_id, '00000000-0000-0000-0000-000000000000'::uuid), domain, code)
         DO UPDATE SET label = EXCLUDED.label`,
      [
        reason.domain,
        reason.code,
        reason.label,
        reason.deferralKind ?? null,
        reason.deferralDays ?? null,
        reason.wastage ?? null,
        reason.domain === 'override',
      ],
    );
  }

  log(
    `facility ${facility.code}: ${String(products.length)} products, ` +
      `${String(assays.length)} assays, ${String(reasons.length)} reason codes`,
  );
  log('');
  log('NOTE: shelf lives, storage temperatures and the mandatory test panel are');
  log('      clinical safety parameters. Confirm them against the facility SOPs');
  log('      and the national standard before go-live (OD-04, OD-05).');
}

/**
 * Development users — one per role, for use with DEV_AUTH_STUB.
 *
 * Deliberate properties:
 *
 *  - `password_hash` is a SENTINEL that is not a valid Argon2 PHC string, so
 *    verification against it can never succeed and these accounts can never
 *    authenticate through the real login path. They exist only for the
 *    development identity stub; remove the stub and they become inert.
 *
 *    (A NULL hash would be the obvious choice, but
 *    `users_active_human_has_password` requires an active human account to have
 *    one — correctly, since an active account that cannot authenticate is
 *    usually a bug. The sentinel satisfies the constraint without creating a
 *    usable credential, and `dev-auth-integration.test.ts` proves Argon2
 *    rejects it.)
 *  - The email domain is `haemos.invalid` — reserved by RFC 2606, so it can
 *    never resolve and a stray notification cannot reach a real mailbox.
 *  - `display_name` is prefixed `DEV` so these accounts are obvious in any
 *    audit view, pick list or report.
 *  - One user per role, each with a DISTINCT id, which is what makes
 *    separation-of-duties testable: act as `lab_scientist` to record a result,
 *    then as `bb_admin` to verify it, and SOD-1 is genuinely satisfied rather
 *    than bypassed.
 *
 * These are not clinical records. No donor, donation, unit, patient or request
 * is created here, and `seed.test.ts` asserts those tables stay empty.
 */
async function seedDevUsers(client: SeedClient, log: (m: string) => void): Promise<void> {
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error(
      'refusing to seed development users in production: these accounts exist only for the authentication stub',
    );
  }

  const facility = await client.query<{ id: string }>(
    `SELECT id FROM facilities ORDER BY created_at LIMIT 1`,
  );
  const facilityId = facility.rows[0]?.id;

  if (facilityId === undefined) {
    throw new Error('seed a facility before seeding development users');
  }

  // A hospital for the portal-side development users.
  const hospital = await client.query<{ id: string }>(
    `INSERT INTO hospitals
       (facility_id, code, name, status, approved_at, approved_by, max_portal_users)
     VALUES ($1, 'DEVHOSP', 'DEV Example Hospital', 'pending', NULL, NULL, 25)
     ON CONFLICT (facility_id, code) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [facilityId],
  );
  const hospitalId = hospital.rows[0]?.id;
  if (hospitalId === undefined) throw new Error('failed to upsert the development hospital');

  let created = 0;

  for (const role of ROLES) {
    // Deliberately NOT a valid Argon2 PHC string ('$argon2id$v=19$...'), so
    // argon2.verify() can never return true for it.
    const unusablePasswordHash = '!NO-LOGIN!development-stub-account-cannot-authenticate';
    const isHospitalRole = role.audience === 'hospital';
    const email = `dev.${role.key}@haemos.invalid`;

    const user = await client.query<{ id: string }>(
      `INSERT INTO users
         (principal_kind, audience, status, email, display_name,
          given_name_enc, family_name_enc,
          hospital_id, primary_facility_id,
          mfa_required, password_hash)
       VALUES ('human', $1::user_audience, 'active', $2, $3,
               '\\x00'::bytea, '\\x00'::bytea,
               $4, $5,
               false, $6)
       ON CONFLICT (lower(email), audience) DO UPDATE SET display_name = EXCLUDED.display_name
       RETURNING id`,
      [
        role.audience,
        email,
        `DEV ${role.name}`,
        isHospitalRole ? hospitalId : null,
        isHospitalRole ? null : facilityId,
        unusablePasswordHash,
      ],
    );

    const userId = user.rows[0]?.id;
    if (userId === undefined) continue;

    const roleRow = await client.query<{ id: string }>(`SELECT id FROM roles WHERE key = $1`, [
      role.key,
    ]);
    const roleId = roleRow.rows[0]?.id;
    if (roleId === undefined) continue;

    // Global roles must NOT be facility-scoped; the enforce_role_scope trigger
    // rejects the wrong combination, which is the behaviour we want to respect
    // rather than work around.
    await client.query(
      `INSERT INTO user_role_assignments (user_id, role_id, facility_id, grant_reason)
       VALUES ($1, $2, $3, 'development identity stub')
       ON CONFLICT DO NOTHING`,
      [userId, roleId, role.isGlobal ? null : facilityId],
    );

    created += 1;
  }

  log(
    `development users: ${String(created)} created (one per role), ` +
      'passwords set to a sentinel that cannot authenticate',
  );
  log('  act as a role with the X-Dev-Role header, e.g. X-Dev-Role: issuing_officer');
}

// --- CLI -------------------------------------------------------------------

async function main(): Promise<void> {
  const databaseUrl = process.env['DATABASE_MIGRATION_URL'] ?? process.env['DATABASE_URL'];

  if (databaseUrl === undefined) {
    process.stderr.write('DATABASE_MIGRATION_URL (or DATABASE_URL) must be set.\n');
    process.exit(1);
  }

  try {
    const starterFacility = process.argv.includes('--no-facility')
      ? {}
      : { withFacility: { code: 'KBB01', name: 'Central Blood Bank', dinPrefix: 'K0001' } };

    const devUsers = process.argv.includes('--dev-users') ? { withDevUsers: true } : {};

    await seed({ databaseUrl, ...starterFacility, ...devUsers });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) void main();
