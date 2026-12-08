/**
 * Signed Booking Links (P4′)
 * --------------------------
 * HMAC-SHA256 tokens that authenticate AND authorize a single booking's
 * manage actions (reschedule / cancel) without a login session. Delivered
 * inside confirmation/reminder messages; web-canonical at /r/:token.
 */

import crypto from 'crypto';
import config from './config.js';
import { businessTimeToEpoch } from './timezone.js';

export interface BookingLinkClaims {
  bookingId: string;
  purpose: 'manage';
  exp: number; // epoch seconds
}

function hmac(payload: string): Buffer {
  return crypto.createHmac('sha256', config.jwtSecret).update(payload).digest();
}

export function signBookingLink(bookingId: string, exp: number): string {
  const payload = Buffer.from(JSON.stringify({ b: bookingId, p: 'manage', e: exp })).toString(
    'base64url',
  );
  return `${payload}.${hmac(payload).toString('base64url')}`;
}

export function verifyBookingLink(token: unknown): BookingLinkClaims | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  let sigBuf: Buffer;
  try {
    sigBuf = Buffer.from(sig, 'base64url');
  } catch {
    return null;
  }
  const expected = hmac(payload);
  if (sigBuf.length !== expected.length || !crypto.timingSafeEqual(sigBuf, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof claims.b !== 'string' || claims.p !== 'manage' || typeof claims.e !== 'number') {
      return null;
    }
    if (claims.e * 1000 <= Date.now()) return null;
    return { bookingId: claims.b, purpose: 'manage', exp: claims.e };
  } catch {
    return null;
  }
}

/** Link lives until appointment start + 2h (min 1h from now, max 30 days). */
export function bookingLinkExpiry(date: string, startTime: string): number {
  const now = Date.now();
  const startMs = businessTimeToEpoch(date, startTime);
  const base = Number.isNaN(startMs) ? now + 7 * 24 * 3600 * 1000 : startMs + 2 * 3600 * 1000;
  const clamped = Math.min(Math.max(base, now + 3600 * 1000), now + 30 * 24 * 3600 * 1000);
  return Math.floor(clamped / 1000);
}

export function bookingManagePath(booking: { id: string; date: string; startTime: string }): string {
  return `/r/${signBookingLink(booking.id, bookingLinkExpiry(booking.date, booking.startTime))}`;
}

/** Notification open/click tracking token (id-only, signed). */
export function signTrackingToken(notificationId: string): string {
  const payload = Buffer.from(JSON.stringify({ n: notificationId, p: 'track' })).toString('base64url');
  return `${payload}.${hmac(payload).toString('base64url')}`;
}

export function verifyTrackingToken(token: unknown): string | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  let sigBuf: Buffer;
  try {
    sigBuf = Buffer.from(sig, 'base64url');
  } catch {
    return null;
  }
  const expected = hmac(payload);
  if (sigBuf.length !== expected.length || !crypto.timingSafeEqual(sigBuf, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof claims.n !== 'string' || claims.p !== 'track') return null;
    return claims.n;
  } catch {
    return null;
  }
}