/**
 * Conformance tests for the permission catalogue and the role matrix.
 *
 * These are not "does the code run" tests. Each one encodes a safety or privacy
 * property from docs/02-roles-and-permissions.md, so that a well-meaning future
 * edit which widens the hospital portal's reach, or gives the system
 * administrator clinical authority, fails the build rather than shipping.
 */

import { describe, expect, it } from 'vitest';
import {
  CLINICAL_PERMISSIONS,
  PERMISSIONS,
  PERMISSION_BY_KEY,
  SEPARATION_OF_DUTIES,
  isPermissionKey,
} from './permissions.js';
import {
  PORTAL_ENVELOPE,
  ROLES,
  ROLE_BY_KEY,
  resolvePermissions,
  validateRoleCatalogue,
} from './roles.js';

describe('permission catalogue', () => {
  it('has no duplicate keys', () => {
    const keys = PERMISSIONS.map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('uses the documented resource:action[:qualifier] shape', () => {
    for (const permission of PERMISSIONS) {
      expect(permission.key).toMatch(/^[a-z][a-z0-9_]*(:[a-z][a-z0-9_]*){1,3}$/);
    }
  });

  it('gives every permission a description', () => {
    for (const permission of PERMISSIONS) {
      expect(permission.description.length).toBeGreaterThan(5);
    }
  });

  it('validates the catalogue and the role grants at import time', () => {
    expect(() => validateRoleCatalogue()).not.toThrow();
  });
});

describe('role catalogue', () => {
  it('grants only permissions that exist', () => {
    for (const role of ROLES) {
      for (const grant of role.grants) {
        expect(isPermissionKey(grant), `role ${role.key} grants unknown ${grant}`).toBe(true);
      }
    }
  });

  it('has no duplicate grants within a role', () => {
    for (const role of ROLES) {
      expect(new Set(role.grants).size, `role ${role.key} has duplicate grants`).toBe(
        role.grants.length,
      );
    }
  });

  it('requires MFA for every role holding release, approval or issue authority', () => {
    const privileged = [
      'unit:release',
      'issuance:authorise',
      'issuance:issue',
      'issuance:emergency',
      'unit:discard:approve',
    ];

    for (const role of ROLES) {
      const holdsPrivileged = role.grants.some((grant) => privileged.includes(grant));
      if (holdsPrivileged) {
        expect(role.requiresMfa, `role ${role.key} holds privileged authority without MFA`).toBe(
          true,
        );
      }
    }
  });

  it('gives the issue window the shortest idle timeout', () => {
    const issuing = ROLE_BY_KEY.get('issuing_officer');
    expect(issuing).toBeDefined();
    const others = ROLES.filter((r) => r.key !== 'issuing_officer');
    for (const role of others) {
      expect(issuing?.sessionIdleMinutes ?? 999).toBeLessThanOrEqual(role.sessionIdleMinutes);
    }
  });
});

describe('P3 — administrative authority is not clinical authority', () => {
  const systemAdmin = ROLE_BY_KEY.get('system_admin');

  it('exists', () => {
    expect(systemAdmin).toBeDefined();
  });

  it('holds no clinical permission', () => {
    const clinical = systemAdmin?.grants.filter((g) => CLINICAL_PERMISSIONS.includes(g)) ?? [];
    expect(clinical, 'system_admin must hold no clinical permission').toEqual([]);
  });

  it('cannot read patient or donor identity', () => {
    expect(systemAdmin?.grants).not.toContain('patient:read:identity');
    expect(systemAdmin?.grants).not.toContain('donor:read:identity');
    expect(systemAdmin?.grants).not.toContain('patient:read');
    expect(systemAdmin?.grants).not.toContain('donor:read');
  });

  it('cannot read the audit log, only verify its integrity', () => {
    // The party with infrastructure access must not be able to read, and so
    // curate, the record of their own actions.
    expect(systemAdmin?.grants).not.toContain('audit:read');
    expect(systemAdmin?.grants).not.toContain('audit:read:all');
    expect(systemAdmin?.grants).not.toContain('audit:export');
    expect(systemAdmin?.grants).toContain('audit:verify');
  });

  it('cannot change clinical safety parameters', () => {
    expect(systemAdmin?.grants).not.toContain('facility:product:manage');
    expect(systemAdmin?.grants).not.toContain('facility:testpanel:manage');
  });
});

describe('the release gate is narrowly held', () => {
  it('grants unit:release to exactly two roles', () => {
    const holders = ROLES.filter((r) => r.grants.includes('unit:release')).map((r) => r.key);
    expect(holders.sort()).toEqual(['bb_admin', 'quality_officer']);
  });

  it('grants test:record only to the laboratory scientist', () => {
    const holders = ROLES.filter((r) => r.grants.includes('test:record')).map((r) => r.key);
    expect(holders).toEqual(['lab_scientist']);
  });

  it('grants compatibility:perform only to the laboratory scientist', () => {
    const holders = ROLES.filter((r) => r.grants.includes('compatibility:perform')).map(
      (r) => r.key,
    );
    expect(holders).toEqual(['lab_scientist']);
  });

  it('keeps the quality officer out of the testing chain they approve', () => {
    const quality = ROLE_BY_KEY.get('quality_officer');
    expect(quality?.grants).not.toContain('test:record');
    expect(quality?.grants).not.toContain('test:verify');
    expect(quality?.grants).not.toContain('compatibility:perform');
    expect(quality?.grants).not.toContain('compatibility:verify');
    // But it does hold the release authority downstream of that chain.
    expect(quality?.grants).toContain('unit:release');
  });

  it('makes stopping easy and un-stopping hard', () => {
    // Anyone who sees something wrong with a bag must be able to quarantine it.
    const canQuarantine = ROLES.filter(
      (r) => r.audience === 'internal' && r.grants.includes('unit:quarantine'),
    ).length;
    const canUnquarantine = ROLES.filter((r) => r.grants.includes('unit:unquarantine')).length;

    expect(canQuarantine).toBeGreaterThanOrEqual(5);
    expect(canUnquarantine).toBeLessThanOrEqual(2);
    expect(canUnquarantine).toBeLessThan(canQuarantine);
  });
});

describe('RBAC §8 — the hospital portal envelope', () => {
  const hospitalRoles = ROLES.filter((r) => r.audience === 'hospital');

  it('has hospital roles', () => {
    expect(hospitalRoles.length).toBeGreaterThan(0);
  });

  it('matches the union of hospital role grants exactly', () => {
    const union = new Set<string>();
    for (const role of hospitalRoles) for (const grant of role.grants) union.add(grant);

    // Both directions. A permission added to a hospital role that is not in the
    // envelope fails; so does an envelope entry nothing uses, which would
    // otherwise rot into an unnoticed allowance.
    expect([...union].sort()).toEqual([...PORTAL_ENVELOPE].sort());
  });

  it('gives no hospital role any donor permission', () => {
    for (const role of hospitalRoles) {
      const donorGrants = role.grants.filter((g) => g.startsWith('donor:'));
      expect(donorGrants, `${role.key} must hold no donor permission`).toEqual([]);
    }
  });

  it('gives no hospital role any unit, inventory or testing permission', () => {
    const forbiddenPrefixes = [
      'unit:',
      // Which blood services this facility buys from, and on what despatch
      // note a given unit arrived, are internal. The database agrees: both
      // tables carry a hospital-denial policy (migration 0011).
      'supplier:',
      'inventory:',
      'temperature:',
      'test:',
      'compatibility:',
      'reservation:',
      'donation:',
      'trace:',
      'audit:',
      'quality:',
      'system:',
      'facility:',
    ];

    for (const role of hospitalRoles) {
      for (const grant of role.grants) {
        for (const prefix of forbiddenPrefixes) {
          expect(
            grant.startsWith(prefix),
            `${role.key} must not hold ${grant} (prefix ${prefix})`,
          ).toBe(false);
        }
      }
    }
  });

  it('never grants a hospital role unit-level availability detail', () => {
    for (const role of hospitalRoles) {
      expect(role.grants).not.toContain('availability:read:detail');
      expect(role.grants).toContain('availability:read:aggregate');
    }
  });

  it('never lets a hospital change the urgency of a request', () => {
    // Urgency allocates resources across hospitals; self-declared emergencies
    // would make the field meaningless.
    for (const role of hospitalRoles) {
      expect(role.grants).not.toContain('request:prioritise');
    }
  });

  it('never lets a hospital hold a clinical permission', () => {
    for (const role of hospitalRoles) {
      const clinical = role.grants.filter((g) => CLINICAL_PERMISSIONS.includes(g));
      expect(clinical, `${role.key} must hold no clinical permission`).toEqual([]);
    }
  });
});

describe('RBAC §7 — elevation', () => {
  it('never offers a clinical permission as an elevation', () => {
    for (const role of ROLES) {
      for (const elevation of role.elevations ?? []) {
        expect(
          CLINICAL_PERMISSIONS.includes(elevation),
          `${role.key} offers clinical ${elevation} as an elevation`,
        ).toBe(false);
      }
    }
  });

  it('never offers release, authorisation or issue as an elevation', () => {
    const never = [
      'unit:release',
      'issuance:authorise',
      'issuance:issue',
      'test:record',
      'compatibility:perform',
    ];
    for (const role of ROLES) {
      for (const elevation of role.elevations ?? []) {
        expect(never).not.toContain(elevation);
      }
    }
  });
});

describe('separation of duties', () => {
  it('documents an enforcement mechanism for every rule', () => {
    for (const rule of SEPARATION_OF_DUTIES) {
      expect(rule.enforcedBy.length, `${rule.id} has no enforcement`).toBeGreaterThan(5);
    }
  });

  it('flags the permissions subject to a different-actor rule', () => {
    const flagged = PERMISSIONS.filter((p) => p.secondActor).map((p) => p.key);
    for (const key of [
      'test:verify',
      'compatibility:verify',
      'unit:release',
      'issuance:issue',
      'issuance:check',
      'unit:discard:approve',
    ]) {
      expect(flagged, `${key} should be flagged secondActor`).toContain(key);
    }
  });
});

describe('resolvePermissions', () => {
  it('unions the grants of several roles', () => {
    const resolved = resolvePermissions(['lab_scientist', 'issuing_officer']);
    expect(resolved.has('compatibility:perform')).toBe(true);
    expect(resolved.has('issuance:issue')).toBe(true);
    // Holding both roles still does not confer release authority.
    expect(resolved.has('unit:release')).toBe(false);
  });

  it('throws on an unknown role', () => {
    expect(() => resolvePermissions(['not_a_role'])).toThrow(/unknown role/);
  });

  it('marks reason-requiring permissions', () => {
    expect(PERMISSION_BY_KEY.get('unit:recall')?.reason).toBe(true);
    expect(PERMISSION_BY_KEY.get('issuance:emergency')?.reason).toBe(true);
    expect(PERMISSION_BY_KEY.get('unit:read')?.reason).toBeUndefined();
  });
});
