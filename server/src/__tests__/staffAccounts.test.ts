/**
 * Phase 1 / WS1 + WS3 — staff-link policy & temporary passwords (pure unit tests)
 */

import { describe, it, expect } from 'vitest';
import bcrypt from 'bcryptjs';
import { resolveStaffLink } from '../staffAccounts.js';
import {
  generateTemporaryPassword,
  isDefaultPasswordHash,
  KNOWN_SHARED_PASSWORDS,
} from '../passwords.js';

const BIZ = { providerId: 'prov_A', ownerUserId: 'owner_A' };

describe('resolveStaffLink (account-takeover guard)', () => {
  it('creates a login when no account exists for the email', () => {
    expect(resolveStaffLink(null, BIZ)).toEqual({ action: 'create' });
  });

  it('manages only employee/manager staff of the SAME business', () => {
    expect(resolveStaffLink({ id: 'u1', role: 'employee', providerId: 'prov_A' }, BIZ)).toEqual({
      action: 'manage',
      userId: 'u1',
      role: 'employee',
    });
    expect(resolveStaffLink({ id: 'u2', role: 'manager', providerId: 'prov_A' }, BIZ).action).toBe(
      'manage',
    );
  });

  it('REFUSES customers (the original takeover vector)', () => {
    const d = resolveStaffLink({ id: 'c1', role: 'customer', providerId: null }, BIZ);
    expect(d.action).toBe('refuse');
  });

  it('REFUSES staff and admins of ANOTHER business', () => {
    for (const role of ['employee', 'manager', 'admin'] as const) {
      expect(resolveStaffLink({ id: 'x', role, providerId: 'prov_B' }, BIZ).action).toBe('refuse');
    }
  });

  it('REFUSES platform operators, even if linked to this business', () => {
    expect(resolveStaffLink({ id: 'm', role: 'master', providerId: null }, BIZ).action).toBe('refuse');
    expect(resolveStaffLink({ id: 'm', role: 'master', providerId: 'prov_A' }, BIZ).action).toBe(
      'refuse',
    );
  });

  it("treats this business's own admin/owner as link-only (never modified)", () => {
    expect(resolveStaffLink({ id: 'a', role: 'admin', providerId: 'prov_A' }, BIZ)).toEqual({
      action: 'link-only',
      userId: 'a',
      role: 'admin',
    });
    // Owner with role 'manager' (seeded salon/mechanic owners) is still protected.
    expect(resolveStaffLink({ id: 'owner_A', role: 'manager', providerId: 'prov_A' }, BIZ).action).toBe(
      'link-only',
    );
  });
});

describe('generateTemporaryPassword', () => {
  it('produces 14-char unambiguous passwords with upper, lower and digit', () => {
    for (let i = 0; i < 200; i++) {
      const p = generateTemporaryPassword();
      expect(p).toHaveLength(14);
      expect(p).toMatch(/[A-Z]/);
      expect(p).toMatch(/[a-z]/);
      expect(p).toMatch(/[0-9]/);
      expect(p).not.toMatch(/[0O1lI]/);
    }
  });

  it('is unique across many generations and never a known shared password', () => {
    const seen = new Set(Array.from({ length: 500 }, () => generateTemporaryPassword()));
    expect(seen.size).toBe(500);
    for (const known of KNOWN_SHARED_PASSWORDS) expect(seen.has(known)).toBe(false);
  });
});

describe('isDefaultPasswordHash', () => {
  it('flags BOTH publicly known shared passwords (operators cannot keep ChangeMe123!)', async () => {
    expect(await isDefaultPasswordHash(await bcrypt.hash('Password123', 4))).toBe(true);
    expect(await isDefaultPasswordHash(await bcrypt.hash('ChangeMe123!', 4))).toBe(true);
    expect(await isDefaultPasswordHash(await bcrypt.hash('a-real-Secret-99', 4))).toBe(false);
    expect(await isDefaultPasswordHash(null)).toBe(false);
  });
});
