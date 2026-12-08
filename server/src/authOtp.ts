/**
 * Email OTP Primitives (P3′)
 * --------------------------
 * Pure helpers for the guest-booking / passwordless email challenge flow.
 * Codes are never stored plaintext; comparison is constant-time.
 */

import crypto from 'crypto';

export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_MAX_VERIFY_ATTEMPTS = 5;
export const OTP_MAX_SENDS_PER_HOUR = 3;

export function generateOtpCode(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

export function hashOtpCode(code: string): string {
  return crypto.createHash('sha256').update(code.trim()).digest('hex');
}

export function verifyOtpHash(inputCode: string, storedHash: string): boolean {
  const a = Buffer.from(hashOtpCode(inputCode), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}