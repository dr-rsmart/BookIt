/**
 * Sprint 2 — Live API Integration Tests (P3′ / P4′ / P5b / X2)
 * Requires the seeded pre-prod database. Uses the dev-only OTP/reset affordances
 * (active because Resend is unconfigured locally).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import app from '../index.js';
import prisma from '../prisma.js';
import { businessNow, businessDateStr } from '../timezone.js';
import { signBookingLink, bookingLinkExpiry } from '../signedLinks.js';
import { runOutboxTick } from '../notifications.js';
import { runBookingMaintenanceTick } from '../cron.js';
import { runRecoveryTick } from '../recovery.js';

describe('>90% — failure detection & recovery (WS1)', () => {
  it('flags an unserved past booking and opens a recovery incident', async () => {
    const yesterday = businessDateStr(new Date(Date.now() - 24 * 60 * 60 * 1000));
    const booking = await prisma.booking.create({
      data: {
        providerId,
        providerName: 'Recovery Test Business',
        serviceName: 'Test Service',
        customerName: 'Recovery Customer',
        customerEmail: `recovery-${Date.now()}@example.com`,
        date: yesterday,
        startTime: '09:00',
        endTime: '10:00',
        status: 'confirmed',
      },
    });
    try {
      await runRecoveryTick();
      const incident = await prisma.bookingIncident.findFirst({
        where: { bookingId: booking.id, type: 'unserved' },
      });
      expect(incident).toBeTruthy();
      expect(incident?.status).toBe('recovering');
    } finally {
      await prisma.bookingIncident.deleteMany({ where: { bookingId: booking.id } });
      await prisma.notificationOutbox.deleteMany({ where: { bookingId: booking.id } });
      await prisma.booking.delete({ where: { id: booking.id } });
    }
  }, 30_000);
});

describe('tenant isolation & master-only business switching', () => {
  it('blocks a business admin from reading another tenant bookings/stats/report', async () => {
    const listRes = await fetch(`${baseUrl}/api/providers?status=published&limit=60`);
    const items = ((await listRes.json()) as any).items as Array<{ id: string }>;
    const other = items.find((p) => p.id !== providerId);
    expect(other).toBeTruthy();
    for (const path of [
      `/api/bookings?provider_id=${other!.id}`,
      `/api/bookings/stats?provider_id=${other!.id}`,
      `/api/bookings/report?provider_id=${other!.id}`,
    ]) {
      const r = await fetch(`${baseUrl}${path}`, { headers: { Cookie: adminCookie } });
      expect(r.status).toBe(403);
    }
  });

  it('rejects non-master demo-login and impersonation (no business-to-business switching)', async () => {
    const dl = await fetch(`${baseUrl}/api/master/demo-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ providerId }),
    });
    expect(dl.status).toBe(403);
    const imp = await fetch(`${baseUrl}/api/master/impersonate/${providerId}`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    expect(imp.status).toBe(403);
  });
});

let server: http.Server;
let baseUrl = '';
let customerCookie = '';
let adminCookie = '';
let providerId = '';

async function login(email: string, password: string) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status).toBe(200);
  return {
    cookie: (res.headers.get('set-cookie') || '').split(';')[0],
    body: (await res.json()) as any,
  };
}

async function createSlotFixture(startTime: string, endTime: string) {
  const prosRes = await fetch(`${baseUrl}/api/professionals?provider_id=${providerId}`);
  const pro = ((await prosRes.json()) as any).items[0];
  const date = businessDateStr(new Date(Date.now() + 3 * 24 * 60 * 60 * 1000));
  const stale = await prisma.slot.findUnique({
    where: {
      providerId_professionalId_date_startTime: {
        providerId,
        professionalId: pro.id,
        date,
        startTime,
      },
    },
  });
  if (stale) {
    await prisma.booking.deleteMany({ where: { slotId: stale.id } });
    await prisma.slot.delete({ where: { id: stale.id } });
  }
  return prisma.slot.create({
    data: { providerId, professionalId: pro.id, date, startTime, endTime, status: 'open' },
  });
}

async function bookSlot(slot: any, cookie: string, key: string) {
  const svcRes = await fetch(`${baseUrl}/api/services?provider_id=${providerId}&active=true`);
  const svcs = ((await svcRes.json()) as any).items as any[];
  // 30-minute fixture slots → pick a service that fits entirely.
  const service = svcs.find((s) => s.duration_minutes <= 30) || svcs[0];
  const res = await fetch(`${baseUrl}/api/bookings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'Idempotency-Key': key },
    body: JSON.stringify({
      provider_id: providerId,
      service_id: service.id,
      service_name: service.name,
      slot_id: slot.id,
      customer_name: 'Sipho Ndlovu',
      customer_email: 'sipho@bookit.com',
      date: slot.date,
      start_time: slot.startTime,
      end_time: slot.endTime,
    }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as any;
}

beforeAll(async () => {
  await prisma.$connect();
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
  customerCookie = (await login('sipho@bookit.com', 'Password123')).cookie;
  adminCookie = (await login('admin@bookit.com', 'Password123')).cookie;
  const mineRes = await fetch(`${baseUrl}/api/providers/mine`, { headers: { Cookie: adminCookie } });
  providerId = ((await mineRes.json()) as any).provider.id;
}, 30_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await prisma.$disconnect();
});

describe('Sprint 2 — passwordless OTP (P3′)', () => {
  const email = `otp-sprint2-${Date.now()}@example.com`;

  it('sends a dev code, rejects wrong codes, verifies into a session, and rate-caps sends', async () => {
    const send = await fetch(`${baseUrl}/api/auth/otp/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    expect(send.status).toBe(200);
    const { devCode } = (await send.json()) as any;
    expect(devCode).toMatch(/^\d{6}$/);

    const wrong = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code: devCode === '000000' ? '111111' : '000000' }),
    });
    expect(wrong.status).toBe(400);

    const verify = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code: devCode }),
    });
    expect(verify.status).toBe(200);
    const { user, token } = (await verify.json()) as any;
    expect(user.email).toBe(email);
    expect(user.role).toBe('customer');
    expect(typeof token).toBe('string');

    const me = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(me.status).toBe(200);

    // Rate cap: 3 sends/hour total (1 already used).
    for (let i = 0; i < 2; i += 1) {
      const r = await fetch(`${baseUrl}/api/auth/otp/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      expect(r.status).toBe(200);
    }
    const capped = await fetch(`${baseUrl}/api/auth/otp/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    expect(capped.status).toBe(429);

    await prisma.emailOtpChallenge.deleteMany({ where: { email } });
    await prisma.user.deleteMany({ where: { email } });
  }, 30_000);
});

describe('Sprint 2 — outbox delivery ladder (P4′)', () => {
  it('commits the outbox job atomically with the booking, backs off failed delivery, and dead-letters', async () => {
    const slot = await createSlotFixture('18:00', '18:30');
    const booking = await bookSlot(slot, customerCookie, `s2-outbox-${Date.now()}`);

    // P4′ crash-safe: the outbox job committed WITH the booking — it must
    // exist immediately after the 201, with no async wait.
    const job = await prisma.notificationOutbox.findFirst({
      where: { bookingId: booking.id, userId: booking.customer_id },
    });
    expect(job).toBeTruthy();
    expect(job!.status).toBe('pending');

    // Age this job to the epoch so the tick (oldest-first, 50 per tick) claims it
    // deterministically even when the database holds a backlog of other due jobs.
    await prisma.notificationOutbox.update({
      where: { id: job!.id },
      data: { nextAttemptAt: new Date(0) },
    });

    // Provider "booking_new" email carries the rich card + dashboard CTA + contact.
    let provJob: any = null;
    const provDeadline = Date.now() + 5000;
    while (!provJob && Date.now() < provDeadline) {
      provJob = await prisma.notificationOutbox.findFirst({
        where: { bookingId: booking.id, type: 'booking_new' },
      });
      if (!provJob) await new Promise((r) => setTimeout(r, 100));
    }
    expect(provJob).toBeTruthy();
    const provData = provJob!.data as any;
    expect(provData.path).toBe('/dashboard/bookings');
    expect(Array.isArray(provData.rows)).toBe(true);
    expect(provData.rows.some(([l]: [string, string]) => l === 'Contact')).toBe(true);

    // No push capability and no Resend locally → delivery fails → backoff.
    await runOutboxTick();
    const after1 = await prisma.notificationOutbox.findUnique({ where: { id: job!.id } });
    expect(after1!.attempts).toBe(1);
    expect(after1!.status).toBe('pending');
    expect(after1!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

    // Force to the final attempt → dead-letter.
    await prisma.notificationOutbox.update({
      where: { id: job!.id },
      data: { attempts: 3, nextAttemptAt: new Date(0) },
    });
    await runOutboxTick();
    const after4 = await prisma.notificationOutbox.findUnique({ where: { id: job!.id } });
    expect(after4!.status).toBe('dead');
    expect(after4!.attempts).toBe(4);

    await prisma.notificationOutbox.deleteMany({ where: { bookingId: booking.id } });
    await prisma.booking.deleteMany({ where: { id: booking.id } });
    await prisma.slot.deleteMany({ where: { id: slot.id } });
  }, 30_000);
});

describe('Sprint 2 — atomic reschedule & signed links (P4′)', () => {
  it('swaps slots atomically, supports token auth, idempotent retries, and token cancel', async () => {
    const slotA = await createSlotFixture('18:30', '19:00');
    const slotB = await createSlotFixture('19:00', '19:30');
    const booking = await bookSlot(slotA, customerCookie, `s2-resched-${Date.now()}`);

    // Session reschedule A → B.
    const move = await fetch(`${baseUrl}/api/bookings/${booking.id}/reschedule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: customerCookie },
      body: JSON.stringify({ slot_id: slotB.id }),
    });
    expect(move.status).toBe(200);
    const moved = (await move.json()) as any;
    expect(moved.slot_id).toBe(slotB.id);
    expect(moved.start_time).toBe(slotB.startTime);
    expect(moved.reminder_sent_at).toBeNull();
    const releasedA = await prisma.slot.findUnique({ where: { id: slotA.id } });
    expect(releasedA!.status).toBe('open');
    const claimedB = await prisma.slot.findUnique({ where: { id: slotB.id } });
    expect(claimedB!.status).toBe('booked');

    // Idempotent retry onto the same slot.
    const retry = await fetch(`${baseUrl}/api/bookings/${booking.id}/reschedule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: customerCookie },
      body: JSON.stringify({ slot_id: slotB.id }),
    });
    expect(retry.status).toBe(200);

    // Signed-link reschedule back to A with NO session.
    const token = signBookingLink(booking.id, bookingLinkExpiry(moved.date, moved.start_time));
    const linkMove = await fetch(`${baseUrl}/api/bookings/${booking.id}/reschedule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot_id: slotA.id, token }),
    });
    expect(linkMove.status).toBe(200);

    // Resolve via token; tampered token rejected.
    const resolve = await fetch(
      `${baseUrl}/api/bookings/resolve?token=${encodeURIComponent(token)}`,
    );
    expect(resolve.status).toBe(200);
    const badResolve = await fetch(
      `${baseUrl}/api/bookings/resolve?token=${encodeURIComponent(`${token.slice(0, -4)}AAAA`)}`,
    );
    expect(badResolve.status).toBe(401);

    // Expired link rejected.
    const expired = signBookingLink(booking.id, Math.floor(Date.now() / 1000) - 10);
    const expiredMove = await fetch(`${baseUrl}/api/bookings/${booking.id}/reschedule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot_id: slotB.id, token: expired }),
    });
    expect(expiredMove.status).toBe(403);

    // Token cancel without session.
    const cancel = await fetch(`${baseUrl}/api/bookings/${booking.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'cancelled', token }),
    });
    expect(cancel.status).toBe(200);
    const finalA = await prisma.slot.findUnique({ where: { id: slotA.id } });
    expect(finalA!.status).toBe('open');

    await prisma.notificationOutbox.deleteMany({ where: { bookingId: booking.id } });
    await prisma.booking.deleteMany({ where: { id: booking.id } });
    await prisma.slot.deleteMany({ where: { id: { in: [slotA.id, slotB.id] } } });
  }, 30_000);
});

describe('Sprint 2 — escalation (P5b) & reset delivery (X2)', () => {
  it('escalates unseen today bookings once', async () => {
    const { dateStr: today } = businessNow();
    const escBooking = await prisma.booking.create({
      data: {
        providerId,
        providerName: 'Escalation Test Clinic',
        serviceName: 'Consultation',
        customerName: 'Escalation Test',
        customerEmail: 'escalation@test.invalid',
        date: today,
        startTime: '23:30',
        endTime: '23:59',
        status: 'confirmed',
        createdAt: new Date(Date.now() - 20 * 60_000),
      },
    });
    // The live dev server's cron shares the CronLock — retry until either our
    // tick or the dev server's tick performs the escalation (bounded wait).
    let stamped = await prisma.booking.findUnique({ where: { id: escBooking.id } });
    const escDeadline = Date.now() + 25_000;
    while (!stamped!.escalatedAt && Date.now() < escDeadline) {
      await runBookingMaintenanceTick();
      await new Promise((r) => setTimeout(r, 1000));
      stamped = await prisma.booking.findUnique({ where: { id: escBooking.id } });
    }
    expect(stamped!.escalatedAt).toBeTruthy();
    const escJob = await prisma.notificationOutbox.findFirst({
      where: { bookingId: escBooking.id, type: 'booking_unacked' },
    });
    expect(escJob).toBeTruthy();

    await prisma.notificationOutbox.deleteMany({ where: { bookingId: escBooking.id } });
    await prisma.notification.deleteMany({ where: { providerId, type: 'booking_unacked' } });
    await prisma.booking.deleteMany({ where: { id: escBooking.id } });
  }, 45_000);

  it('delivers a working reset link (dev affordance) and resets the password', async () => {
    const email = `reset-sprint2-${Date.now()}@example.com`;
    await prisma.user.create({ data: { email, fullName: 'Reset Test', role: 'customer' } });
    const forgot = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    expect(forgot.status).toBe(200);
    const { devResetUrl } = (await forgot.json()) as any;
    expect(typeof devResetUrl).toBe('string');
    const resetToken = new URL(devResetUrl).searchParams.get('token');
    expect(resetToken).toBeTruthy();

    const reset = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: resetToken, newPassword: 'NewPass123!' }),
    });
    expect(reset.status).toBe(200);
    const relogin = await login(email, 'NewPass123!');
    expect(relogin.body.user.email).toBe(email);

    await prisma.user.deleteMany({ where: { email } });
  }, 30_000);
});