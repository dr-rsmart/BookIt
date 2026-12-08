/**
 * Sprint 2 — Unit tests: signed links (P4′), OTP primitives (P3′), outbox policy.
 */

import { describe, it, expect } from 'vitest';
import { signBookingLink, verifyBookingLink, bookingLinkExpiry } from '../signedLinks.js';
import { generateOtpCode, hashOtpCode, verifyOtpHash } from '../authOtp.js';
import { OUTBOX_MAX_ATTEMPTS, OUTBOX_BACKOFF_MS } from '../notifications.js';
import { signTrackingToken, verifyTrackingToken } from '../signedLinks.js';
import { isLiveEmailEnabled } from '../emailService.js';

describe('email live-send gate (spam safety)', () => {
  it('suppresses live email outside production unless explicitly opted in', () => {
    const prevEnv = process.env.NODE_ENV;
    const prevAllow = process.env.EMAIL_ALLOW_NON_PROD;
    const prevPass = process.env.SMTP_PASS;
    try {
      process.env.NODE_ENV = 'development';
      delete process.env.EMAIL_ALLOW_NON_PROD;
      process.env.SMTP_PASS = 'dummy';
      expect(isLiveEmailEnabled()).toBe(false);
      process.env.EMAIL_ALLOW_NON_PROD = 'true';
      expect(isLiveEmailEnabled()).toBe(true);
      process.env.NODE_ENV = 'test';
      expect(isLiveEmailEnabled()).toBe(false);
    } finally {
      if (prevEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevEnv;
      if (prevAllow === undefined) delete process.env.EMAIL_ALLOW_NON_PROD;
      else process.env.EMAIL_ALLOW_NON_PROD = prevAllow;
      if (prevPass === undefined) delete process.env.SMTP_PASS;
      else process.env.SMTP_PASS = prevPass;
    }
  });
});

describe('notification tracking tokens (>90% WS2)', () => {
  it('roundtrips a valid tracking token and rejects tampering', () => {
    const token = signTrackingToken('notif_abc');
    expect(verifyTrackingToken(token)).toBe('notif_abc');
    expect(verifyTrackingToken('garbage')).toBeNull();
    expect(verifyTrackingToken('')).toBeNull();
    expect(verifyTrackingToken(null)).toBeNull();
    const [payload, sig] = token.split('.');
    expect(verifyTrackingToken(`${payload}.AAAA${sig.slice(4)}`)).toBeNull();
    const forged = Buffer.from(JSON.stringify({ n: 'other', p: 'track' })).toString('base64url');
    expect(verifyTrackingToken(`${forged}.${sig}`)).toBeNull();
  });
});

describe('signed booking links', () => {
  it('roundtrips a valid manage link', () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = signBookingLink('bk_123', exp);
    const claims = verifyBookingLink(token);
    expect(claims).toEqual({ bookingId: 'bk_123', purpose: 'manage', exp });
  });

  it('rejects tampered payloads, signatures, garbage, and expired links', () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = signBookingLink('bk_123', exp);
    const [payload, sig] = token.split('.');
    const forgedPayload = Buffer.from(JSON.stringify({ b: 'bk_other', p: 'manage', e: exp })).toString('base64url');
    expect(verifyBookingLink(`${forgedPayload}.${sig}`)).toBeNull();
    expect(verifyBookingLink(`${payload}.AAAA${sig.slice(4)}`)).toBeNull();
    expect(verifyBookingLink('not-a-token')).toBeNull();
    expect(verifyBookingLink('')).toBeNull();
    expect(verifyBookingLink(null)).toBeNull();
    expect(verifyBookingLink(signBookingLink('bk_123', Math.floor(Date.now() / 1000) - 10))).toBeNull();
  });

  it('expires links at appointment start + 2h with sane clamps', () => {
    const future = bookingLinkExpiry('2027-06-01', '10:00');
    expect(future).toBeGreaterThan(Math.floor(Date.now() / 1000));
    const past = bookingLinkExpiry('2020-01-01', '10:00');
    const nowSec = Math.floor(Date.now() / 1000);
    expect(past).toBeGreaterThanOrEqual(nowSec + 3500);
    expect(past).toBeLessThanOrEqual(nowSec + 30 * 24 * 3600 + 5);
  });
});

describe('email OTP primitives', () => {
  it('generates 6-digit codes and verifies hashes constant-time', () => {
    const code = generateOtpCode();
    expect(code).toMatch(/^\d{6}$/);
    const hash = hashOtpCode(code);
    expect(verifyOtpHash(code, hash)).toBe(true);
    expect(verifyOtpHash(` ${code} `, hash)).toBe(true);
    expect(verifyOtpHash('000000' === code ? '111111' : '000000', hash)).toBe(false);
    expect(verifyOtpHash(code, 'zz')).toBe(false);
  });
});

describe('outbox retry policy', () => {
  it('dead-letters after 4 attempts with ascending backoff', () => {
    expect(OUTBOX_MAX_ATTEMPTS).toBe(4);
    expect(OUTBOX_BACKOFF_MS).toHaveLength(3);
    expect(OUTBOX_BACKOFF_MS[0]).toBeLessThan(OUTBOX_BACKOFF_MS[1]);
    expect(OUTBOX_BACKOFF_MS[1]).toBeLessThan(OUTBOX_BACKOFF_MS[2]);
  });
});