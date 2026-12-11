/**
 * Password Policies & Temporary Provisioning Passwords
 * ----------------------------------------------------
 * Accounts created or reset on someone's behalf (staff logins, onboarded
 * business admins) receive a cryptographically random one-time password that
 * is shown once to the provisioning user and must be changed on first login.
 *
 * The well-known shared passwords below are still used by the LOCAL demo seed,
 * so they are treated as "default" — a user can never keep one of them.
 */

import crypto from 'crypto';
import bcrypt from 'bcryptjs';

/** Demo/seed password (local development + store-review demo accounts only). */
export const DEFAULT_PASSWORD = 'Password123';

/** Every publicly known shared password that must never be kept by a real account. */
export const KNOWN_SHARED_PASSWORDS: readonly string[] = [DEFAULT_PASSWORD, 'ChangeMe123!'];

// Unambiguous alphabet: no 0/O, 1/l/I — the password is read aloud / retyped by staff.
const TEMP_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
const TEMP_LENGTH = 14;

/**
 * Generates a one-time temporary password (≈80 bits of entropy) using a CSPRNG
 * with rejection sampling (no modulo bias). Always contains upper, lower and digit.
 */
export function generateTemporaryPassword(length = TEMP_LENGTH): string {
  const max = Math.floor(256 / TEMP_ALPHABET.length) * TEMP_ALPHABET.length;
  for (;;) {
    let out = '';
    while (out.length < length) {
      for (const byte of crypto.randomBytes(length * 2)) {
        if (byte < max) out += TEMP_ALPHABET[byte % TEMP_ALPHABET.length];
        if (out.length === length) break;
      }
    }
    if (/[A-Z]/.test(out) && /[a-z]/.test(out) && /[0-9]/.test(out)) return out;
  }
}

/** True when the hash matches any publicly known shared password. */
export async function isDefaultPasswordHash(hash: string | null | undefined): Promise<boolean> {
  if (!hash) return false;
  for (const candidate of KNOWN_SHARED_PASSWORDS) {
    if (await bcrypt.compare(candidate, hash)) return true;
  }
  return false;
}
