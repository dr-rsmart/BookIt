/**
 * Phase 0 — Destructive Seed Guard (C1)
 * -------------------------------------
 * seed.ts wipes every table. It must never run against a populated
 * production database without an explicit operator override.
 */

import { describe, it, expect } from 'vitest';
import { evaluateSeedSafety, isProductionLike } from '../seedGuard.js';

const EMPTY = { users: 0, providers: 0, bookings: 0 };
const POPULATED = { users: 42, providers: 15, bookings: 310 };

describe('isProductionLike', () => {
  it('detects NODE_ENV=production', () => {
    expect(isProductionLike({ NODE_ENV: 'production' })).toBe(true);
  });

  it('detects a Railway production environment even without NODE_ENV', () => {
    expect(isProductionLike({ RAILWAY_ENVIRONMENT_NAME: 'production' })).toBe(true);
    expect(isProductionLike({ RAILWAY_ENVIRONMENT: 'Production' })).toBe(true);
  });

  it('treats development, test and non-production Railway environments as non-production', () => {
    expect(isProductionLike({ NODE_ENV: 'development' })).toBe(false);
    expect(isProductionLike({ NODE_ENV: 'test' })).toBe(false);
    expect(isProductionLike({ RAILWAY_ENVIRONMENT_NAME: 'staging' })).toBe(false);
    expect(isProductionLike({})).toBe(false);
  });
});

describe('evaluateSeedSafety', () => {
  it('always allows seeding an empty database (first boot), even in production', () => {
    expect(evaluateSeedSafety({ NODE_ENV: 'production' }, EMPTY).allowed).toBe(true);
  });

  it('REFUSES to wipe a populated production database', () => {
    const verdict = evaluateSeedSafety({ NODE_ENV: 'production' }, POPULATED);
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toContain('42 users');
    expect(verdict.reason).toContain('ALLOW_DESTRUCTIVE_SEED=true');
  });

  it('refuses when only a single real row exists (e.g. one booking)', () => {
    const verdict = evaluateSeedSafety(
      { RAILWAY_ENVIRONMENT_NAME: 'production' },
      { users: 0, providers: 0, bookings: 1 },
    );
    expect(verdict.allowed).toBe(false);
  });

  it('requires the exact opt-in value "true"', () => {
    for (const value of ['1', 'yes', 'TRUE', '', undefined]) {
      expect(
        evaluateSeedSafety({ NODE_ENV: 'production', ALLOW_DESTRUCTIVE_SEED: value }, POPULATED)
          .allowed,
      ).toBe(false);
    }
    expect(
      evaluateSeedSafety({ NODE_ENV: 'production', ALLOW_DESTRUCTIVE_SEED: 'true' }, POPULATED)
        .allowed,
    ).toBe(true);
  });

  it('allows reseeding local/dev databases (existing developer workflow)', () => {
    expect(evaluateSeedSafety({ NODE_ENV: 'development' }, POPULATED).allowed).toBe(true);
    expect(evaluateSeedSafety({}, POPULATED).allowed).toBe(true);
  });
});
