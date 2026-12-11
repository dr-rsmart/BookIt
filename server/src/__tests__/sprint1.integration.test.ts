/**
 * Sprint 1 — Live API Integration Tests (P1 / P2 / P5a / X1)
 * -----------------------------------------------------------
 * Requires the seeded pre-prod database (same prerequisite as
 * api.integration.test.ts). Validates idempotent replay, server-side price
 * authority, the slotless-booking guard, next-available, implicit provider
 * acknowledgment, and 7-day JWT expiry.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import app from '../index.js';
import prisma from '../prisma.js';
import { businessNow, businessDateStr } from '../timezone.js';

let server: http.Server;
let baseUrl = '';
let customerCookie = '';
let adminCookie = '';
let customerToken = '';
let providerId = '';

async function login(email: string, password: string): Promise<{ cookie: string; token: string }> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status).toBe(200);
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  const body = (await res.json()) as any;
  return { cookie, token: body.token };
}

/** Creates a dedicated future test slot + priced service (self-healing setup). */
async function createBookableFixture(pid: string): Promise<{ slot: any; service: any }> {
  const [servicesRes, prosRes] = await Promise.all([
    fetch(`${baseUrl}/api/services?provider_id=${pid}&active=true&limit=50`, {
      headers: { Cookie: customerCookie },
    }),
    fetch(`${baseUrl}/api/professionals?provider_id=${pid}`, {
      headers: { Cookie: customerCookie },
    }),
  ]);
  const services = ((await servicesRes.json()) as any).items as any[];
  const pros = ((await prosRes.json()) as any).items as any[];
  // The 30-minute fixture slot must cover the whole service length.
  const service =
    services.find((s) => s.price != null && s.duration_minutes <= 30) ||
    services.find((s) => s.duration_minutes <= 30) ||
    services[0];
  const pro = pros[0];
  expect(service).toBeTruthy();
  expect(pro).toBeTruthy();

  const date = businessDateStr(new Date(Date.now() + 3 * 24 * 60 * 60 * 1000));
  const startTime = '15:45';
  const stale = await prisma.slot.findUnique({
    where: {
      providerId_professionalId_date_startTime: {
        providerId: pid,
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
  const slot = await prisma.slot.create({
    data: {
      providerId: pid,
      professionalId: pro.id,
      date,
      startTime,
      endTime: '16:15',
      status: 'open',
    },
  });
  return { slot, service };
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
  const customer = await login('sipho@bookit.com', 'Password123');
  customerCookie = customer.cookie;
  customerToken = customer.token;
  const admin = await login('admin@bookit.com', 'Password123');
  adminCookie = admin.cookie;
  const mineRes = await fetch(`${baseUrl}/api/providers/mine`, {
    headers: { Cookie: adminCookie },
  });
  providerId = ((await mineRes.json()) as any).provider.id;
}, 30_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await prisma.$disconnect();
});

describe('Sprint 1 — booking integrity & availability', () => {
  it('issues JWTs with a 7-day expiry (X1)', () => {
    const payload = JSON.parse(Buffer.from(customerToken.split('.')[1], 'base64url').toString());
    expect(typeof payload.exp).toBe('number');
    expect(payload.exp - payload.iat).toBe(7 * 24 * 60 * 60);
  });

  it('serves a cutoff-aware next-available slot (P2)', async () => {
    const res = await fetch(`${baseUrl}/api/slots/next-available?provider_id=${providerId}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect('slot' in body).toBe(true);
    if (body.slot) {
      const { dateStr: today } = businessNow();
      expect(body.slot.status).toBe('open');
      expect(body.slot.date >= today).toBe(true);
    }
  });

  it('rejects customer bookings without a slot (P1 slotless guard)', async () => {
    const res = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: customerCookie },
      body: JSON.stringify({
        provider_id: providerId,
        service_id: 'any',
        service_name: 'Consultation',
        customer_name: 'Sipho Ndlovu',
        customer_email: 'sipho@bookit.com',
        date: '2027-01-15',
        start_time: '09:00',
        end_time: '09:30',
      }),
    });
    expect(res.status).toBe(400);
  });

  it('replays idempotent retries, enforces server-side price, and conflicts on slot reuse (P1)', async () => {
    const { slot, service } = await createBookableFixture(providerId);
    const key = `sprint1-${Date.now()}-replay`;

    // Owner-defined extras: the business's own add-on catalog is authoritative.
    await prisma.provider.update({
      where: { id: providerId },
      data: { addons: [{ id: 'test-addon', label: 'Test add-on', price: 50 }] },
    });

    const payload = {
      provider_id: providerId,
      provider_name: 'Sandton Medical & Family Clinic',
      service_id: service.id,
      service_name: service.name,
      slot_id: slot.id,
      customer_name: 'Sipho Ndlovu',
      customer_email: 'sipho@bookit.com',
      date: slot.date,
      start_time: slot.startTime,
      end_time: slot.endTime,
      price: 1, // tampered client price — must be ignored
      metadata: { addons: [{ id: 'test-addon', label: 'Test add-on', price: 999 }] },
    };
    const headers = {
      'Content-Type': 'application/json',
      Cookie: customerCookie,
      'Idempotency-Key': key,
    };

    const first = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    expect(first.status).toBe(201);
    const created = (await first.json()) as any;
    // Price authority: service base + owner-catalog add-on, NOT client amounts.
    expect(created.price).toBeCloseTo(Number(service.price) + 50, 2);
    // Slot authority: date/time come from the claimed slot.
    expect(created.date).toBe(slot.date);
    expect(created.start_time).toBe(slot.startTime);

    // Same key = replay of the original booking (200, same id), no duplicate.
    const replay = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as any).id).toBe(created.id);

    // Different key, same slot = genuine conflict.
    const conflict = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { ...headers, 'Idempotency-Key': `${key}-other` },
      body: JSON.stringify(payload),
    });
    expect(conflict.status).toBe(409);

    // Cleanup: cancel so the slot returns to the open pool.
    const cancel = await fetch(`${baseUrl}/api/bookings/${created.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: customerCookie },
      body: JSON.stringify({ status: 'cancelled' }),
    });
    expect(cancel.status).toBe(200);
    await prisma.booking.deleteMany({ where: { id: created.id } });
    await prisma.slot.deleteMany({ where: { id: slot.id } });
  }, 30_000);

  it("acknowledges today's bookings for managers only (P5a)", async () => {
    const denied = await fetch(`${baseUrl}/api/bookings/ack-today`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: customerCookie },
      body: JSON.stringify({ provider_id: providerId }),
    });
    expect(denied.status).toBe(403);

    const ack = await fetch(`${baseUrl}/api/bookings/ack-today`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ provider_id: providerId }),
    });
    expect(ack.status).toBe(200);
    const body = (await ack.json()) as any;
    expect(body.success).toBe(true);
    expect(typeof body.acked).toBe('number');
  });
});