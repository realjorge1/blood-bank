/**
 * Role definitions and their permission grants.
 *
 * The normative source is the matrix in `docs/02-roles-and-permissions.md`.
 * `roles.test.ts` asserts:
 *   - every granted key exists in the permission catalogue;
 *   - no hospital role holds a permission outside the portal envelope;
 *   - `system_admin` holds no clinical permission and cannot read patient or
 *     donor identity or the audit log;
 *   - `unit:release` is held by exactly two roles.
 *
 * Those assertions are the reason this file is data rather than prose: a
 * well-meaning edit that widens the portal's reach fails the build.
 */

import { assertPermissionKey, PERMISSION_BY_KEY } from './permissions.js';

export type RoleAudience = 'internal' | 'hospital';

export interface RoleDefinition {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly audience: RoleAudience;
  /** Global roles are not facility-bound; everything else is facility-scoped. */
  readonly isGlobal: boolean;
  readonly requiresMfa: boolean;
  readonly sessionIdleMinutes: number;
  readonly grants: readonly string[];
  /** Break-glass only: time-boxed, reasoned, raises a quality review. */
  readonly elevations?: readonly string[];
}

// ---------------------------------------------------------------------------

const SYSTEM_ADMIN: RoleDefinition = {
  key: 'system_admin',
  name: 'System administrator',
  description:
    'Keeps the platform running. No clinical authority: cannot release units, authorise issues, record results, or read the audit log.',
  audience: 'internal',
  isGlobal: true,
  requiresMfa: true,
  sessionIdleMinutes: 15,
  grants: [
    'system:config:read',
    'system:config:update',
    'system:facility:create',
    'system:facility:update',
    'system:facility:read',
    'system:integration:manage',
    'system:job:read',
    'system:job:manage',
    'system:health:read',
    'user:read',
    'user:create',
    'user:update',
    'user:deactivate',
    'user:role:assign',
    'user:mfa:reset',
    'user:password:reset',
    'user:session:revoke',
    'role:read',
    'role:manage',
    'facility:read',
    'facility:update',
    'audit:verify',
    'notification:read:own',
    'notification:template:manage',
  ],
  // Break-glass only, for a support investigation. Never clinical.
  elevations: ['donor:read:identity'],
};

const BB_ADMIN: RoleDefinition = {
  key: 'bb_admin',
  name: 'Blood bank administrator',
  description:
    'Accountable for one facility. Broad authority including release and issue authorisation.',
  audience: 'internal',
  isGlobal: false,
  requiresMfa: true,
  sessionIdleMinutes: 20,
  grants: [
    'system:facility:read',
    'system:job:read',
    'system:health:read',
    'user:read',
    'user:create',
    'user:update',
    'user:deactivate',
    'user:role:assign',
    'user:mfa:reset',
    'user:password:reset',
    'user:session:revoke',
    'role:read',
    'facility:read',
    'facility:update',
    'facility:location:manage',
    'facility:product:manage',
    'facility:testpanel:manage',
    'facility:threshold:manage',
    'hospital:read',
    'hospital:create',
    'hospital:update',
    'hospital:approve',
    'hospital:suspend',
    'hospital:user:manage',
    'donor:read',
    'donor:read:identity',
    'donor:create',
    'donor:update',
    'donor:screen',
    'donor:defer',
    'donor:defer:override',
    'donor:merge',
    'donor:export',
    'donation:read',
    'donation:create',
    'donation:update',
    'donation:discard',
    'donation:session:manage',
    'test:read',
    'test:verify',
    'test:amend',
    'test:panel:read',
    'unit:read',
    'unit:create',
    'unit:update',
    'unit:label:print',
    'unit:modify',
    'unit:split',
    'unit:pool',
    'unit:release',
    'unit:quarantine',
    'unit:unquarantine',
    'unit:discard:request',
    'unit:discard:approve',
    'unit:recall',
    'unit:receive:external',
    'supplier:read',
    'supplier:manage',
    'inventory:read',
    'inventory:move',
    'inventory:count',
    'inventory:count:reconcile',
    'inventory:transfer:create',
    'inventory:transfer:receive',
    'temperature:read',
    'temperature:record',
    'temperature:excursion:review',
    'patient:read',
    'patient:read:identity',
    'patient:create',
    'patient:update',
    'patient:history:read',
    'request:read',
    'request:create',
    'request:update',
    'request:accept',
    'request:reject',
    'request:cancel',
    'request:prioritise',
    'request:sample:receive',
    'compatibility:read',
    'compatibility:verify',
    'reservation:read',
    'reservation:create',
    'reservation:extend',
    'reservation:cancel',
    'issuance:read',
    'issuance:authorise',
    'issuance:issue',
    'issuance:check',
    'issuance:emergency',
    'issuance:return:receive',
    'issuance:return:disposition',
    'transfusion:outcome:record',
    'transfusion:reaction:report',
    'transfusion:reaction:investigate',
    'quality:deviation:read',
    'quality:deviation:create',
    'quality:deviation:close',
    'quality:review:read',
    'quality:review:close',
    'quality:document:manage',
    'availability:read:aggregate',
    'availability:read:detail',
    'audit:read',
    'audit:export',
    'audit:verify',
    'trace:read',
    'report:read',
    'report:export',
    'report:export:identified',
    'notification:read:own',
    'notification:template:manage',
    'notification:broadcast',
  ],
};

const QUALITY_OFFICER: RoleDefinition = {
  key: 'quality_officer',
  name: 'Quality officer',
  description:
    'Guards the release gate and the quality system. Deliberately holds neither test:record nor test:verify, so as not to sit in the testing chain they approve.',
  audience: 'internal',
  isGlobal: false,
  requiresMfa: true,
  sessionIdleMinutes: 20,
  grants: [
    'system:facility:read',
    'user:read',
    'role:read',
    'facility:read',
    'facility:location:manage',
    'facility:product:manage',
    'facility:testpanel:manage',
    'facility:threshold:manage',
    'hospital:read',
    'hospital:suspend',
    'donor:read',
    'donor:read:identity',
    'donor:defer',
    'donor:defer:override',
    'donor:merge',
    'donor:export',
    'donation:read',
    'donation:update',
    'donation:discard',
    'test:read',
    'test:amend',
    'test:panel:read',
    'unit:read',
    'unit:update',
    'unit:label:print',
    'unit:release',
    'unit:quarantine',
    'unit:unquarantine',
    'unit:discard:request',
    'unit:discard:approve',
    'unit:recall',
    'supplier:read',
    'inventory:read',
    'inventory:count',
    'inventory:count:reconcile',
    'inventory:transfer:create',
    'inventory:transfer:receive',
    'temperature:read',
    'temperature:record',
    'temperature:excursion:review',
    'patient:read',
    'patient:read:identity',
    'patient:history:read',
    'request:read',
    'request:reject',
    'request:cancel',
    'request:prioritise',
    'compatibility:read',
    'reservation:read',
    'reservation:extend',
    'reservation:cancel',
    'issuance:read',
    'issuance:authorise',
    'issuance:check',
    'issuance:emergency',
    'issuance:return:receive',
    'issuance:return:disposition',
    'transfusion:outcome:record',
    'transfusion:reaction:report',
    'transfusion:reaction:investigate',
    'quality:deviation:read',
    'quality:deviation:create',
    'quality:deviation:close',
    'quality:review:read',
    'quality:review:close',
    'quality:document:manage',
    'availability:read:aggregate',
    'availability:read:detail',
    'audit:read',
    'audit:export',
    'audit:verify',
    'trace:read',
    'report:read',
    'report:export',
    'report:export:identified',
    'notification:read:own',
    'notification:broadcast',
  ],
};

const LAB_SCIENTIST: RoleDefinition = {
  key: 'lab_scientist',
  name: 'Laboratory scientist',
  description:
    "Performs and records the laboratory work. Can verify other people's results and reserve units after crossmatch, but cannot release units to stock.",
  audience: 'internal',
  isGlobal: false,
  requiresMfa: true,
  sessionIdleMinutes: 30,
  grants: [
    'facility:read',
    'hospital:read',
    'donor:read',
    'donor:read:identity',
    'donor:update',
    'donor:screen',
    'donor:defer',
    'donation:read',
    'donation:create',
    'donation:update',
    'donation:discard',
    'test:read',
    'test:record',
    'test:verify',
    'test:amend',
    'test:panel:read',
    'unit:read',
    'unit:create',
    'unit:update',
    'unit:label:print',
    'unit:modify',
    'unit:split',
    'unit:pool',
    'unit:quarantine',
    'unit:discard:request',
    'inventory:read',
    'inventory:move',
    'temperature:read',
    'temperature:record',
    'patient:read',
    'patient:read:identity',
    'patient:create',
    'patient:update',
    'patient:history:read',
    'request:read',
    'request:create',
    'request:update',
    'request:accept',
    'request:reject',
    'request:cancel',
    'request:sample:receive',
    'compatibility:read',
    'compatibility:perform',
    'compatibility:verify',
    'reservation:read',
    'reservation:create',
    'reservation:extend',
    'reservation:cancel',
    'issuance:read',
    'issuance:check',
    'issuance:return:receive',
    'transfusion:outcome:record',
    'transfusion:reaction:report',
    'transfusion:reaction:investigate',
    'quality:deviation:read',
    'quality:deviation:create',
    'availability:read:aggregate',
    'availability:read:detail',
    'trace:read',
    'report:read',
    'report:export',
    'notification:read:own',
  ],
};

const BB_OFFICER: RoleDefinition = {
  key: 'bb_officer',
  name: 'Blood bank officer',
  description:
    'The generalist: donors, donations, request intake, component preparation. No release, no issue, no approval.',
  audience: 'internal',
  isGlobal: false,
  requiresMfa: false,
  sessionIdleMinutes: 30,
  grants: [
    'facility:read',
    'hospital:read',
    'hospital:create',
    'hospital:update',
    'donor:read',
    'donor:read:identity',
    'donor:create',
    'donor:update',
    'donor:screen',
    'donation:read',
    'donation:create',
    'donation:update',
    'donation:discard',
    'donation:session:manage',
    'test:read',
    'test:panel:read',
    'unit:read',
    'unit:create',
    'unit:update',
    'unit:label:print',
    'unit:modify',
    'unit:split',
    'unit:quarantine',
    'unit:discard:request',
    'unit:receive:external',
    'supplier:read',
    'inventory:read',
    'inventory:move',
    'inventory:count',
    'temperature:read',
    'temperature:record',
    'patient:read',
    'patient:read:identity',
    'patient:create',
    'patient:update',
    'patient:history:read',
    'request:read',
    'request:create',
    'request:update',
    'request:accept',
    'request:sample:receive',
    'compatibility:read',
    'reservation:read',
    'issuance:read',
    'issuance:check',
    'issuance:return:receive',
    'transfusion:outcome:record',
    'transfusion:reaction:report',
    'quality:deviation:read',
    'quality:deviation:create',
    'availability:read:aggregate',
    'availability:read:detail',
    'trace:read',
    'report:read',
    'notification:read:own',
  ],
};

const INVENTORY_OFFICER: RoleDefinition = {
  key: 'inventory_officer',
  name: 'Inventory officer',
  description:
    'Physical custody and the cold chain. Moves and counts stock but never releases or issues it. Holds no patient or donor permission.',
  audience: 'internal',
  isGlobal: false,
  requiresMfa: false,
  sessionIdleMinutes: 30,
  grants: [
    'facility:read',
    'facility:location:manage',
    'facility:threshold:manage',
    'donation:read',
    'unit:read',
    'unit:label:print',
    'unit:quarantine',
    'unit:discard:request',
    'unit:receive:external',
    'supplier:read',
    'inventory:read',
    'inventory:move',
    'inventory:count',
    'inventory:transfer:create',
    'inventory:transfer:receive',
    'temperature:read',
    'temperature:record',
    'request:read',
    'reservation:read',
    'issuance:read',
    'issuance:return:receive',
    'quality:deviation:read',
    'quality:deviation:create',
    'availability:read:aggregate',
    'availability:read:detail',
    'report:read',
    'report:export',
    'notification:read:own',
  ],
};

const ISSUING_OFFICER: RoleDefinition = {
  key: 'issuing_officer',
  name: 'Authorised issuing personnel',
  description:
    'Performs the final identity check and handover. Can issue but cannot authorise its own issues. Shortest idle timeout: the issue window is a shared workstation.',
  audience: 'internal',
  isGlobal: false,
  requiresMfa: true,
  sessionIdleMinutes: 10,
  grants: [
    'facility:read',
    'hospital:read',
    'unit:read',
    'unit:quarantine',
    'inventory:read',
    'inventory:move',
    'temperature:read',
    'temperature:record',
    // Required for the identity check at the issue window: the whole point of
    // the check is reading the patient's name against the request.
    'patient:read',
    'patient:read:identity',
    'request:read',
    'compatibility:read',
    'reservation:read',
    'issuance:read',
    'issuance:issue',
    'issuance:check',
    'issuance:return:receive',
    'transfusion:reaction:report',
    'quality:deviation:read',
    'quality:deviation:create',
    'availability:read:aggregate',
    'availability:read:detail',
    'notification:read:own',
  ],
};

const AUDITOR: RoleDefinition = {
  key: 'auditor',
  name: 'Auditor (read-only)',
  description: 'Reads everything, writes nothing.',
  audience: 'internal',
  isGlobal: false,
  requiresMfa: true,
  sessionIdleMinutes: 20,
  grants: [
    'system:config:read',
    'system:facility:read',
    'system:job:read',
    'system:health:read',
    'user:read',
    'role:read',
    'facility:read',
    'hospital:read',
    'donor:read',
    'donor:export',
    'donation:read',
    'test:read',
    'test:panel:read',
    'unit:read',
    'supplier:read',
    'inventory:read',
    'temperature:read',
    'patient:read',
    'patient:history:read',
    'request:read',
    'compatibility:read',
    'reservation:read',
    'issuance:read',
    'quality:deviation:read',
    'quality:review:read',
    'availability:read:aggregate',
    'availability:read:detail',
    'audit:read',
    'audit:read:all',
    'audit:export',
    'audit:verify',
    'trace:read',
    'report:read',
    'report:export',
    'notification:read:own',
  ],
  elevations: ['donor:read:identity', 'patient:read:identity'],
};

// ---------------------------------------------------------------------------
// Hospital roles. Their union must equal PORTAL_ENVELOPE exactly.
// ---------------------------------------------------------------------------

const HOSPITAL_ADMIN: RoleDefinition = {
  key: 'hospital_admin',
  name: 'Hospital administrator',
  description: "Manages their own hospital's users and sees their own hospital's full history.",
  audience: 'hospital',
  isGlobal: false,
  requiresMfa: true,
  sessionIdleMinutes: 20,
  grants: [
    'availability:read:aggregate',
    'hospital:user:read:own',
    'hospital:user:manage:own',
    'patient:read',
    'patient:read:identity',
    'patient:history:read',
    'request:read:own',
    'request:create:own',
    'request:update:own',
    'request:cancel:own',
    'issuance:read:own',
    'issuance:receipt:confirm:own',
    'transfusion:outcome:record:own',
    'transfusion:reaction:report',
    'report:read',
    'report:export',
    'notification:read:own',
  ],
};

const HOSPITAL_REQUESTER: RoleDefinition = {
  key: 'hospital_requester',
  name: 'Hospital requester',
  description:
    "Checks aggregate availability and submits and tracks their own hospital's requests.",
  audience: 'hospital',
  isGlobal: false,
  requiresMfa: false,
  sessionIdleMinutes: 30,
  grants: [
    'availability:read:aggregate',
    'patient:read',
    'patient:read:identity',
    'patient:create',
    'patient:update',
    'patient:history:read',
    'request:read:own',
    'request:create:own',
    'request:update:own',
    'request:cancel:own',
    'issuance:read:own',
    'issuance:receipt:confirm:own',
    'transfusion:outcome:record:own',
    'transfusion:reaction:report',
    'notification:read:own',
  ],
};

export const ROLES: readonly RoleDefinition[] = [
  SYSTEM_ADMIN,
  BB_ADMIN,
  QUALITY_OFFICER,
  LAB_SCIENTIST,
  BB_OFFICER,
  INVENTORY_OFFICER,
  ISSUING_OFFICER,
  AUDITOR,
  HOSPITAL_ADMIN,
  HOSPITAL_REQUESTER,
];

export const ROLE_BY_KEY: ReadonlyMap<string, RoleDefinition> = new Map(
  ROLES.map((r) => [r.key, r]),
);

/**
 * The complete set of permissions any hospital principal may hold
 * (RBAC §8). Asserted by test to equal the union of the hospital roles'
 * grants, so widening the portal's reach requires editing this list on purpose.
 *
 * Hospital-side `patient:*` and `report:*` grants are additionally narrowed to
 * the caller's own hospital by row-level security on `hospital_id`; the `:own`
 * suffix is not repeated on every key.
 */
export const PORTAL_ENVELOPE: readonly string[] = [
  'availability:read:aggregate',
  'hospital:user:read:own',
  'hospital:user:manage:own',
  'patient:read',
  'patient:read:identity',
  'patient:create',
  'patient:update',
  'patient:history:read',
  'request:read:own',
  'request:create:own',
  'request:update:own',
  'request:cancel:own',
  'issuance:read:own',
  'issuance:receipt:confirm:own',
  'transfusion:outcome:record:own',
  'transfusion:reaction:report',
  'report:read',
  'report:export',
  'notification:read:own',
];

/** Resolve the effective permission set for a set of role keys. */
export function resolvePermissions(roleKeys: readonly string[]): ReadonlySet<string> {
  const out = new Set<string>();
  for (const key of roleKeys) {
    const role = ROLE_BY_KEY.get(key);
    if (!role) throw new Error(`unknown role "${key}"`);
    for (const grant of role.grants) out.add(grant);
  }
  return out;
}

/** Validate the whole catalogue. Called at API startup so a bad edit cannot boot. */
export function validateRoleCatalogue(): void {
  for (const role of ROLES) {
    for (const grant of role.grants) assertPermissionKey(grant);
    for (const elevation of role.elevations ?? []) {
      assertPermissionKey(elevation);
      const permission = PERMISSION_BY_KEY.get(elevation);
      if (permission?.clinical) {
        throw new Error(
          `role "${role.key}" lists clinical permission "${elevation}" as an elevation; clinical authority is never granted by break-glass (RBAC §7).`,
        );
      }
    }
  }

  const envelope = new Set(PORTAL_ENVELOPE);
  for (const role of ROLES) {
    if (role.audience !== 'hospital') continue;
    for (const grant of role.grants) {
      if (!envelope.has(grant)) {
        throw new Error(
          `hospital role "${role.key}" grants "${grant}", which is outside PORTAL_ENVELOPE (RBAC §8).`,
        );
      }
    }
  }
}
