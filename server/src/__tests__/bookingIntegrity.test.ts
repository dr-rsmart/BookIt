/**
 * Sprint 1 — Booking Integrity Primitives (P1) & Session Expiry (X1)
 * ------------------------------------------------------------------
 * Pure unit tests: idempotency key normalization, authoritative customer
 * price computation, provider-ack serialization, and token refresh policy.
 */

import { describe, it, expect } from 'vitest';
import { Prisma } from '@prisma/client';
import {
  normalizeIdempotencyKey,
  computeCustomerPrice,
  MAX_ADDONS_TOTAL,
} from '../bookingIntegrity.js';
import { serializeBooking } from '../serializers.js';
import { shouldRefreshToken, SESSION_TTL_SECONDS } from '../middleware/auth.js';

describe('normalizeIdempotencyKey', () => {
  it('accepts UUID and URL-safe keys, trimming whitespace', () => {
    const uuid = '3f2b8c9e-1d4a-4e7b-9c2f-8a5d6e7f0a1b';
    expect(normalizeIdempotencyKey(uuid)).toBe(uuid);
    expect(normalizeIdempotencyKey('  bk-abc12345  ')).toBe('bk-abc12345');
    expect(normalizeIdempotencyKey('a'.repeat(100))).toBe('a'.repeat(100));
  });

  it('rejects malformed, short, long, or non-string keys', () => {
    expect(normalizeIdempotencyKey('short')).toBeNull();
    expect(normalizeIdempotencyKey('a'.repeat(101))).toBeNull();
    expect(normalizeIdempotencyKey('bad key!')).toBeNull();
    expect(normalizeIdempotencyKey('')).toBeNull();
    expect(normalizeIdempotencyKey(null)).toBeNull();
    expect(normalizeIdempotencyKey(undefined)).toBeNull();
    expect(normalizeIdempotencyKey(42)).toBeNull();
  });
});

describe('computeCustomerPrice (server-side price authority)', () => {
  it('uses the service base rate and re-sums add-ons, ignoring inflated addons_total', () => {
    const price = computeCustomerPrice(650, {
      addons: [
        { id: 'a', label: 'A', price: 50 },
        { id: 'b', label: 'B', price: 25 },
      ],
      addons_total: 999_999, // client-reported total must be ignored
    });
    expect(price?.toString()).toBe('725');
  });

  it('supports Decimal service prices and fractional add-ons', () => {
    const price = computeCustomerPrice(new Prisma.Decimal('480.50'), {
      addons: [{ id: 'a', label: 'A', price: 19.5 }],
    });
    expect(price?.toString()).toBe('500');
  });

  it('returns add-ons only for rate-on-request services, null when nothing applies', () => {
    expect(computeCustomerPrice(null, { addons: [{ price: 50 }] })?.toString()).toBe('50');
    expect(computeCustomerPrice(null, {})).toBeNull();
    expect(computeCustomerPrice(null, null)).toBeNull();
  });

  it('ignores negative, non-numeric, and malformed add-on entries', () => {
    const price = computeCustomerPrice(100, {
      addons: [{ price: -5 }, { price: 'abc' }, null, 42, { price: 30 }],
    });
    expect(price?.toString()).toBe('130');
  });

  it('caps add-on totals at the sanity bound', () => {
    const price = computeCustomerPrice(100, {
      addons: [{ price: MAX_ADDONS_TOTAL * 2 }],
    });
    expect(Number(price)).toBe(100 + MAX_ADDONS_TOTAL);
  });
});

describe('add-on catalog authority (>90% WS5)', () => {
  it('prices known add-ons from the server catalog, ignoring tampered client prices', () => {
    const price = computeCustomerPrice(100, {
      addons: [{ id: 'scalp_ritual', label: 'Tampered', price: 1 }],
    });
    expect(price?.toString()).toBe('280'); // 100 base + 180 catalog price
  });

  it('keeps the bounded client price for unknown add-on ids', () => {
    const price = computeCustomerPrice(100, {
      addons: [{ id: 'custom_unknown_addon', label: 'Custom', price: 40 }],
    });
    expect(price?.toString()).toBe('140');
  });
});

describe('serializeBooking provider acknowledgment (P5a)', () => {
  const base = {
    id: 'bk_ack',
    providerId: 'prov_1',
    providerName: 'Test Clinic',
    serviceId: null,
    serviceName: 'Consultation',
    professionalId: null,
    professionalName: null,
    slotId: null,
    customerId: 'cust_1',
    customerName: 'Test Customer',
    customerEmail: 'test@bookit.com',
    customerPhone: '',
    date: '2026-12-09',
    startTime: '09:00',
    endTime: '09:30',
    price: null,
    notes: '',
    status: 'confirmed' as const,
    reminderSentAt: null,
    createdAt: new Date('2026-12-08T08:00:00.000Z'),
    updatedAt: new Date('2026-12-08T08:00:00.000Z'),
  };

  it('serializes providerAckAt when present and null when absent', () => {
    const acked = serializeBooking({
      ...base,
      providerAckAt: new Date('2026-12-08T09:00:00.000Z'),
    });
    expect(acked.provider_ack_at).toBe('2026-12-08T09:00:00.000Z');

    const unacked = serializeBooking(base);
    expect(unacked.provider_ack_at).toBeNull();
  });
});

describe('session token refresh policy (X1)', () => {
  it('flags legacy tokens without exp and tokens within 24h of expiry', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    expect(shouldRefreshToken({} as any)).toBe(true);
    expect(shouldRefreshToken({ exp: nowSec + 3600 } as any)).toBe(true);
    expect(shouldRefreshToken({ exp: nowSec + 2 * 24 * 60 * 60 } as any)).toBe(false);
    expect(SESSION_TTL_SECONDS).toBe(7 * 24 * 60 * 60);
  });
});