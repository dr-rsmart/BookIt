/**
 * Destructive Seed Guard
 * ----------------------
 * `seed.ts` begins by deleting every User, Provider, Service, Slot, Booking and
 * AuditLog row. This guard makes that impossible against a populated production
 * database unless an operator explicitly opts in with ALLOW_DESTRUCTIVE_SEED=true.
 *
 * Seeding an EMPTY database is always allowed (the wipe is a no-op), so fresh
 * environments still bootstrap automatically.
 */

export interface ExistingRowCounts {
  users: number;
  providers: number;
  bookings: number;
}

export interface SeedSafetyVerdict {
  allowed: boolean;
  reason: string;
}

type Env = Record<string, string | undefined>;

/** True for NODE_ENV=production or a Railway environment named "production". */
export function isProductionLike(env: Env = process.env): boolean {
  if (env.NODE_ENV === 'production') return true;
  const railwayEnv = (env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_ENVIRONMENT || '').trim().toLowerCase();
  return railwayEnv === 'production';
}

export function evaluateSeedSafety(env: Env, counts: ExistingRowCounts): SeedSafetyVerdict {
  const existing = counts.users + counts.providers + counts.bookings;
  if (existing === 0) {
    return { allowed: true, reason: 'Database is empty — seeding is non-destructive.' };
  }
  if (!isProductionLike(env)) {
    return {
      allowed: true,
      reason: `Non-production environment — existing demo data (${existing} rows) will be replaced.`,
    };
  }
  if (env.ALLOW_DESTRUCTIVE_SEED === 'true') {
    return {
      allowed: true,
      reason: `ALLOW_DESTRUCTIVE_SEED=true — explicitly wiping ${existing} production rows.`,
    };
  }
  return {
    allowed: false,
    reason:
      `Refusing to seed: this is a production database holding ${counts.users} users, ` +
      `${counts.providers} businesses and ${counts.bookings} bookings, and seeding deletes ALL of them. ` +
      'Set ALLOW_DESTRUCTIVE_SEED=true for a single deliberate run if this is truly intended.',
  };
}
