/**
 * Booking Integrity Primitives (P1)
 * ---------------------------------
 * Intent-time idempotency key normalization and authoritative customer-side
 * price computation. The client never dictates what a customer pays: the base
 * rate comes from the Service record and add-ons are re-summed from the
 * metadata.addons array (the client-reported addons_total is ignored).
 */

import { Prisma } from '@prisma/client';
import { catalogAddonPrice } from './addonCatalog.js';

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;

/** Returns a safe idempotency key or null when absent/malformed. */
export function normalizeIdempotencyKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return KEY_PATTERN.test(trimmed) ? trimmed : null;
}

/** Sanity bound for client-reported add-on totals (ZAR). */
export const MAX_ADDONS_TOTAL = 100_000;

/**
 * Computes the authoritative booking price for customer (non-manager) bookings.
 * Mirrors the wizard's display math: base service rate + re-summed add-ons.
 * Returns null when the service is "rate on request" and no add-ons apply.
 */
export function computeCustomerPrice(
  servicePrice: Prisma.Decimal | number | string | null | undefined,
  metadata: unknown,
  providerAddons?: unknown,
): Prisma.Decimal | null {
  const baseNum =
    servicePrice != null && servicePrice !== '' && Number.isFinite(Number(servicePrice))
      ? Number(servicePrice)
      : null;

  const meta =
    metadata && typeof metadata === 'object' && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};

  const ownerAddons = Array.isArray(providerAddons)
    ? new Map(
        (providerAddons as Array<Record<string, unknown>>)
          .filter((a) => a && typeof a === 'object' && typeof a.id === 'string')
          .map((a) => [String(a.id), Number(a.price) || 0] as const),
      )
    : null;

  let addons = 0;
  if (Array.isArray(meta.addons)) {
    for (const entry of meta.addons) {
      if (entry && typeof entry === 'object') {
        const id = (entry as Record<string, unknown>).id;
        const p = Number((entry as Record<string, unknown>).price);
        if (ownerAddons) {
          // Owner-defined extras: the business's own catalog is authoritative.
          const ownerPrice = typeof id === 'string' ? ownerAddons.get(id) : undefined;
          if (ownerPrice !== undefined && ownerPrice > 0) {
            addons += Math.min(ownerPrice, MAX_ADDONS_TOTAL);
          }
        } else if (Number.isFinite(p) && p > 0) {
          const trusted = catalogAddonPrice(id, p);
          addons += Math.min(trusted, MAX_ADDONS_TOTAL);
        }
      }
    }
  }
  addons = Math.min(addons, MAX_ADDONS_TOTAL);

  if (baseNum == null && addons <= 0) return null;
  const total = (baseNum ?? 0) + addons;
  return new Prisma.Decimal(total.toFixed(2));
}