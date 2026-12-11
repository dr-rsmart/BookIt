/**
 * Staff Login Account Linking Policy (Phase 1 / WS1 — account-takeover guard)
 * ---------------------------------------------------------------------------
 * A business may provision or manage login accounts ONLY for its own staff.
 * Typing an email into the Team screen must never re-home, re-role or
 * re-password an account that belongs to a customer, another business,
 * the business owner/admin, or a Platform Master.
 */

import type { Role } from '@prisma/client';

export interface ExistingAccount {
  id: string;
  role: Role;
  providerId: string | null;
}

export interface BusinessContext {
  providerId: string;
  /** Provider.ownerUserId — the owner is always "this business", even if providerId is unset. */
  ownerUserId?: string | null;
}

export type StaffLinkDecision =
  /** No account exists for this email — a new staff login may be created. */
  | { action: 'create' }
  /** The account is already employee/manager staff of THIS business — its role may be managed. */
  | { action: 'manage'; userId: string; role: Role }
  /**
   * The email is this business's own owner/admin (e.g. a sole trader listing themselves
   * as a bookable professional). The professional may be saved, but the account is
   * NEVER modified (no role, password or tenant change) from the Team screen.
   */
  | { action: 'link-only'; userId: string; role: Role }
  /** The email belongs to someone outside this business — refuse. */
  | { action: 'refuse'; reason: string };

export const STAFF_ROLES: readonly Role[] = ['employee', 'manager'];

export function resolveStaffLink(
  existing: ExistingAccount | null,
  business: BusinessContext,
): StaffLinkDecision {
  if (!existing) return { action: 'create' };

  if (existing.role === 'master') {
    return { action: 'refuse', reason: 'This email belongs to a platform operator account.' };
  }

  const isOwner = Boolean(business.ownerUserId) && existing.id === business.ownerUserId;
  const inBusiness = existing.providerId === business.providerId;

  if (isOwner || (inBusiness && existing.role === 'admin')) {
    return { action: 'link-only', userId: existing.id, role: existing.role };
  }
  if (inBusiness && STAFF_ROLES.includes(existing.role)) {
    return { action: 'manage', userId: existing.id, role: existing.role };
  }
  return {
    action: 'refuse',
    reason:
      'This email already belongs to another BookIt! account. Ask the person to use a different email for their staff login.',
  };
}

/** Error code returned to clients when an email is owned by another account. */
export const EMAIL_BELONGS_TO_ANOTHER_ACCOUNT = 'EMAIL_BELONGS_TO_ANOTHER_ACCOUNT';
