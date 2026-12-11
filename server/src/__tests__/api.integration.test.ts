/**
 * BookIt! Live API Integration Tests
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import app from '../index.js';
import prisma from '../prisma.js';

let server: http.Server;
let baseUrl = '';
let cookieHeader = '';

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
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await prisma.$disconnect();
});

describe('BookIt! API Integration', () => {
  it('returns healthy status from /health and /ready', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.status).toBe('ok');
    expect(body.service).toBe('BookIt!');
    expect(body.database.status).toBe('healthy');
  });

  it('lists published South African businesses from /api/providers across all 13 category templates', async () => {
    const res = await fetch(`${baseUrl}/api/providers?status=published`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(Array.isArray(body.items)).toBe(true);
    expect(body.items.length).toBeGreaterThanOrEqual(15);
    expect(body.items.some((p: any) => p.name.includes('Sandton Medical'))).toBe(true);
    expect(body.items.every((p: any) => typeof p.template_id === 'string' && p.template_id.length > 0)).toBe(true);

    // Filtering by category template 'Healthcare' matches Doctor and Dentist providers
    const healthRes = await fetch(
      `${baseUrl}/api/providers?status=published&category=${encodeURIComponent('Healthcare')}`,
    );
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as any;
    expect(healthBody.items.length).toBeGreaterThanOrEqual(2);
    expect(healthBody.items.every((p: any) => p.template_id === 'Healthcare')).toBe(true);
  });

  it('authenticates clinic admin and returns httpOnly session cookie + provider context', async () => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'admin@bookit.com',
        password: 'Password123',
      }),
    });

    expect(res.status).toBe(200);
    const setCookie = res.headers.get('set-cookie') || '';
    expect(setCookie).toContain('bt_token=');
    cookieHeader = setCookie.split(';')[0];

    const body = (await res.json()) as any;
    expect(body.user.email).toBe('admin@bookit.com');
    expect(body.user.role).toBe('admin');
    expect(body.user.provider?.name).toContain('Sandton Medical');
  });

  it('fetches provider dashboard KPI stats and today schedule for authenticated business owner', async () => {
    const mineRes = await fetch(`${baseUrl}/api/providers/mine`, {
      headers: { Cookie: cookieHeader },
    });
    expect(mineRes.status).toBe(200);
    const { provider } = (await mineRes.json()) as any;
    expect(provider).toBeTruthy();

    const statsRes = await fetch(
      `${baseUrl}/api/bookings/stats?provider_id=${encodeURIComponent(provider.id)}`,
      { headers: { Cookie: cookieHeader } },
    );
    expect(statsRes.status).toBe(200);
    const stats = (await statsRes.json()) as any;
    expect(typeof stats.todayCount).toBe('number');
    expect(typeof stats.upcomingCount).toBe('number');
    expect(stats.revenue).toBeGreaterThan(0);
    expect(Array.isArray(stats.todaySchedule)).toBe(true);
  });

  it('authenticates Platform Master and returns cross-tenant platform KPIs & audit trail', async () => {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'master@smartpatel.co.za',
        password: 'Password123',
      }),
    });
    expect(loginRes.status).toBe(200);
    const masterCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

    const masterStatsRes = await fetch(`${baseUrl}/api/master/stats`, {
      headers: { Cookie: masterCookie },
    });
    expect(masterStatsRes.status).toBe(200);
    const masterStats = (await masterStatsRes.json()) as any;
    expect(masterStats.totalProviders).toBeGreaterThanOrEqual(6);
    expect(masterStats.totalBookings).toBeGreaterThanOrEqual(4);

    const auditRes = await fetch(`${baseUrl}/api/audit`, {
      headers: { Cookie: masterCookie },
    });
    expect(auditRes.status).toBe(200);
    expect(auditRes.headers.get('x-total-count')).toBeTruthy();
    const auditBody = (await auditRes.json()) as any;
    expect(auditBody.items.length).toBeGreaterThanOrEqual(2);
  });

  it('serves OpenAPI 3.1 contract at /api/openapi.json and 200-OK anonymous session probe at /api/auth/session', async () => {
    const oaRes = await fetch(`${baseUrl}/api/openapi.json`);
    expect(oaRes.status).toBe(200);
    const spec = (await oaRes.json()) as any;
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.info.title).toContain('BookIt!');

    const sessRes = await fetch(`${baseUrl}/api/auth/session`);
    expect(sessRes.status).toBe(200);
    const sessBody = (await sessRes.json()) as any;
    expect(sessBody.authenticated).toBe(false);
    expect(sessBody.user).toBeNull();
  });

  it('enforces cross-tenant isolation by rejecting service creation for another provider', async () => {
    // Sign in as customer (sipho@bookit.com)
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'sipho@bookit.com',
        password: 'Password123',
      }),
    });
    expect(loginRes.status).toBe(200);
    const customerCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

    const provRes = await fetch(`${baseUrl}/api/providers?status=published`);
    const provBody = (await provRes.json()) as any;
    const targetProviderId = provBody.items[0].id;

    // Attempt to create a service on a provider not owned by Sipho -> must return 403
    const createRes = await fetch(`${baseUrl}/api/services`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: customerCookie,
      },
      body: JSON.stringify({
        provider_id: targetProviderId,
        name: 'Unauthorized Service',
        duration_minutes: 30,
        price: 100,
      }),
    });
    expect(createRes.status).toBe(403);
  });

  it('authenticates all Platform Master operator accounts (ricardo, raees & hassen @smartpatel.tech)', async () => {
    for (const email of ['ricardo@smartpatel.tech', 'raees@smartpatel.tech', 'hassen@smartpatel.tech']) {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'ChangeMe123!' }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body.user.email).toBe(email);
      expect(body.user.role).toBe('master');
    }
  });

  it('switches from Master operator into any Browse business via Simulator demo-login and resolves /api/providers/mine', async () => {
    // 1. Login as Ricardo Smart (Master)
    const masterLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ricardo@smartpatel.tech', password: 'ChangeMe123!' }),
    });
    expect(masterLoginRes.status).toBe(200);
    const masterLoginBody = (await masterLoginRes.json()) as any;
    const masterCookie = (masterLoginRes.headers.get('set-cookie') || '').split(';')[0];

    // 2. Fetch published Browse businesses and pick Atelier Hair & Beauty Studio
    const browseRes = await fetch(`${baseUrl}/api/providers?status=published`);
    const browseBody = (await browseRes.json()) as any;
    const atelier = browseBody.items.find((p: any) => p.name.includes('Atelier Hair'));
    expect(atelier).toBeTruthy();

    // 3. Launch Simulator Persona for Atelier Hair & Beauty Studio
    const demoRes = await fetch(`${baseUrl}/api/master/demo-login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: masterCookie,
        Authorization: `Bearer ${masterLoginBody.token}`,
      },
      body: JSON.stringify({
        email: atelier.owner_email,
        providerId: atelier.id,
      }),
    });
    expect(demoRes.status).toBe(200);
    const demoBody = (await demoRes.json()) as any;
    expect(demoBody.success).toBe(true);
    expect(demoBody.token).toBeTruthy();
    expect(demoBody.providerId).toBe(atelier.id);
    const demoCookie = (demoRes.headers.get('set-cookie') || '').split(';')[0];

    // 4. Verify /api/providers/mine returns Atelier Hair & Beauty Studio (even if old Bearer header were sent alongside new cookie)
    const mineRes = await fetch(`${baseUrl}/api/providers/mine`, {
      headers: {
        Cookie: demoCookie,
        Authorization: `Bearer ${masterLoginBody.token}`,
      },
    });
    expect(mineRes.status).toBe(200);
    const mineBody = (await mineRes.json()) as any;
    expect(mineBody.provider).toBeTruthy();
    expect(mineBody.provider.id).toBe(atelier.id);
    expect(mineBody.provider.name).toContain('Atelier Hair');
    expect(mineBody.provider.template_id).toBe('Hair, Beauty & Wellness');
  });

  it('atomically prevents double-booking race condition under concurrent requests', async () => {
    // 1. Create a dedicated test slot
    const provRes = await fetch(`${baseUrl}/api/providers?status=published`);
    const provBody = (await provRes.json()) as any;
    // Pick a provider that actually has professionals + active services.
    let provider: any;
    let pro: any;
    let service: any;
    for (const p of provBody.items) {
      const [prosRes, svcRes] = await Promise.all([
        fetch(`${baseUrl}/api/professionals?provider_id=${p.id}`),
        fetch(`${baseUrl}/api/services?provider_id=${p.id}&active=true`),
      ]);
      const pros = ((await prosRes.json()) as any).items;
      const svcs = ((await svcRes.json()) as any).items;
      // The 30-minute fixture slot must cover the whole service length.
      const fitting = (svcs || []).find((s: any) => s.duration_minutes <= 30 && s.kind !== 'group');
      if (pros?.length && fitting) {
        provider = p;
        pro = pros[0];
        service = fitting;
        break;
      }
    }
    expect(provider).toBeTruthy();

    const slotDate = '2026-12-15';
    // Self-healing setup: clear residue from interrupted prior runs.
    const staleSlot = await prisma.slot.findUnique({
      where: {
        providerId_professionalId_date_startTime: {
          providerId: provider.id,
          professionalId: pro.id,
          date: slotDate,
          startTime: '16:00',
        },
      },
    });
    if (staleSlot) {
      await prisma.booking.deleteMany({ where: { slotId: staleSlot.id } });
      await prisma.slot.delete({ where: { id: staleSlot.id } });
    }
    const testSlot = await prisma.slot.create({
      data: {
        providerId: provider.id,
        professionalId: pro.id,
        date: slotDate,
        startTime: '16:00',
        endTime: '16:30',
        status: 'open',
      },
    });

    // 2. Authenticate customer
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'sipho@bookit.com',
        password: 'Password123',
      }),
    });
    const customerCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

    // 3. Fire two concurrent booking attempts for the same slot
    const bookPayload = {
      provider_id: provider.id,
      provider_name: provider.name,
      service_id: service.id,
      service_name: service.name,
      slot_id: testSlot.id,
      date: slotDate,
      start_time: '16:00',
      end_time: '16:30',
      customer_name: 'Sipho Zulu',
      customer_email: 'sipho@bookit.com',
    };

    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: customerCookie },
        body: JSON.stringify(bookPayload),
      }),
      fetch(`${baseUrl}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: customerCookie },
        body: JSON.stringify(bookPayload),
      }),
    ]);

    const statuses = [resA.status, resB.status].sort();
    // Exactly one must succeed (201) and the other must conflict (409)
    expect(statuses).toEqual([201, 409]);

    const winnerRes = resA.status === 201 ? resA : resB;
    const winnerData = (await winnerRes.json()) as any;
    expect(winnerData.id).toBeTruthy();

    // Verify slot is booked in DB
    const updatedSlot = await prisma.slot.findUnique({ where: { id: testSlot.id } });
    expect(updatedSlot?.status).toBe('booked');
    expect(updatedSlot?.bookingId).toBe(winnerData.id);

    // 4. Cancel the booking and verify slot is automatically released back to 'open'
    const cancelRes = await fetch(`${baseUrl}/api/bookings/${winnerData.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: customerCookie },
      body: JSON.stringify({ status: 'cancelled' }),
    });
    expect(cancelRes.status).toBe(200);

    const releasedSlot = await prisma.slot.findUnique({ where: { id: testSlot.id } });
    expect(releasedSlot?.status).toBe('open');
    expect(releasedSlot?.bookingId).toBeNull();

    // Clean up test slot and booking
    await prisma.booking.deleteMany({ where: { id: winnerData.id } });
    await prisma.slot.deleteMany({ where: { id: testSlot.id } });
  });

  it('enforces strong password on registration, supports mobile Bearer auth, logs UGC reports, and deletes account with slot release & PII erasure (Apple 5.1.1(v) & Google Play)', async () => {
    // 1. Reject registration with empty/short password (no silent Password123 fallback)
    const badRegRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'shortpwd@bookit.com',
        password: '',
        fullName: 'Short Pwd',
      }),
    });
    expect(badRegRes.status).toBe(400);

    // 2. Register a fresh customer account
    const uniqueEmail = `delete-test-${Date.now()}@bookit.com`;
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: uniqueEmail,
        password: 'SecureUserPass99!',
        fullName: 'Erasure Test User',
        phone: '+27 82 000 9999',
      }),
    });
    expect(regRes.status).toBe(201);
    const regBody = (await regRes.json()) as any;
    expect(regBody.token).toBeTruthy();
    expect(regBody.user.email).toBe(uniqueEmail);
    const bearerToken = regBody.token as string;

    // 3. Verify mobile Bearer token works with non-HTTPS mobile Origin header (Expo / React Native CSRF compatibility)
    const profileUpdateRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearerToken}`,
        Origin: 'bookit://mobile',
      },
      body: JSON.stringify({
        fullName: 'Erasure Test User Updated',
        phone: '+27 82 000 9999',
      }),
    });
    expect(profileUpdateRes.status).toBe(200);

    // 4. Create a test slot and book it as this customer
    const provRes = await fetch(`${baseUrl}/api/providers?status=published`);
    const provBody = (await provRes.json()) as any;
    // Pick a provider that actually has professionals + active services.
    let provider: any;
    let pro: any;
    let service: any;
    for (const p of provBody.items) {
      const [prosRes, svcRes] = await Promise.all([
        fetch(`${baseUrl}/api/professionals?provider_id=${p.id}`),
        fetch(`${baseUrl}/api/services?provider_id=${p.id}&active=true`),
      ]);
      const pros = ((await prosRes.json()) as any).items;
      const svcs = ((await svcRes.json()) as any).items;
      // The 30-minute fixture slot must cover the whole service length.
      const fitting = (svcs || []).find((s: any) => s.duration_minutes <= 30 && s.kind !== 'group');
      if (pros?.length && fitting) {
        provider = p;
        pro = pros[0];
        service = fitting;
        break;
      }
    }
    expect(provider).toBeTruthy();

    const slotDate = '2026-12-20';
    // Self-healing setup: clear residue from interrupted prior runs.
    const staleSlot = await prisma.slot.findUnique({
      where: {
        providerId_professionalId_date_startTime: {
          providerId: provider.id,
          professionalId: pro.id,
          date: slotDate,
          startTime: '17:00',
        },
      },
    });
    if (staleSlot) {
      await prisma.booking.deleteMany({ where: { slotId: staleSlot.id } });
      await prisma.slot.delete({ where: { id: staleSlot.id } });
    }
    const erasureSlot = await prisma.slot.create({
      data: {
        providerId: provider.id,
        professionalId: pro.id,
        date: slotDate,
        startTime: '17:00',
        endTime: '17:30',
        status: 'open',
      },
    });

    const bookingRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearerToken}`,
      },
      body: JSON.stringify({
        provider_id: provider.id,
        provider_name: provider.name,
        service_id: service.id,
        service_name: service.name,
        slot_id: erasureSlot.id,
        date: slotDate,
        start_time: '17:00',
        end_time: '17:30',
        customer_name: 'Erasure Test User Updated',
        customer_email: uniqueEmail,
      }),
    });
    expect(bookingRes.status).toBe(201);
    const createdBooking = (await bookingRes.json()) as any;

    // 5. Submit a UGC Trust & Safety report on the provider (Apple Guideline 1.2)
    const reportRes = await fetch(`${baseUrl}/api/providers/${provider.id}/report`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearerToken}`,
      },
      body: JSON.stringify({
        category: 'other',
        reason: 'Automated compliance verification report',
      }),
    });
    expect(reportRes.status).toBe(201);

    // 6. Permanently delete the account via DELETE /api/auth/account
    const delRes = await fetch(`${baseUrl}/api/auth/account`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearerToken}`,
      },
      body: JSON.stringify({
        password: 'SecureUserPass99!',
        reason: 'Testing Apple 5.1.1(v) & Google Play account deletion',
      }),
    });
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as any;
    expect(delBody.success).toBe(true);
    expect(delBody.cancelledBookingsCount).toBe(1);

    // 7. Verify User is deleted, Slot is released back to 'open', and Booking PII is anonymized
    const deletedUser = await prisma.user.findUnique({ where: { email: uniqueEmail } });
    expect(deletedUser).toBeNull();

    const releasedSlot = await prisma.slot.findUnique({ where: { id: erasureSlot.id } });
    expect(releasedSlot?.status).toBe('open');
    expect(releasedSlot?.bookingId).toBeNull();

    const scrubbedBooking = await prisma.booking.findUnique({ where: { id: createdBooking.id } });
    expect(scrubbedBooking?.status).toBe('cancelled');
    expect(scrubbedBooking?.customerId).toBeNull();
    expect(scrubbedBooking?.customerEmail).toBe('deleted@bookit.invalid');
    expect(scrubbedBooking?.customerName).toBe('Deleted User');

    // Clean up test booking and slot
    await prisma.booking.deleteMany({ where: { id: createdBooking.id } });
    await prisma.slot.deleteMany({ where: { id: erasureSlot.id } });
  });

  it('enforces Master-only category changes, accepts image uploads, creates manual walk-in bookings, and expires open slots past cutoff', async () => {
    // 1. Login as business admin (admin@bookit.com)
    const adminLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@bookit.com', password: 'Password123' }),
    });
    expect(adminLoginRes.status).toBe(200);
    const adminBody = (await adminLoginRes.json()) as any;
    const adminToken = adminBody.token as string;

    const mineRes = await fetch(`${baseUrl}/api/providers/mine`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const { provider } = (await mineRes.json()) as any;
    expect(provider).toBeTruthy();

    // 2. Business admin attempting to change category must be blocked with 403
    const forbiddenCatRes = await fetch(`${baseUrl}/api/providers/${provider.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ category: 'Automotive' }),
    });
    expect(forbiddenCatRes.status).toBe(403);

    // 3. Master account can update the business category via /api/master/providers/:id/category
    const masterLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'master@smartpatel.co.za', password: 'Password123' }),
    });
    const masterBody = (await masterLoginRes.json()) as any;
    const masterToken = masterBody.token as string;

    const masterCatRes = await fetch(`${baseUrl}/api/master/providers/${provider.id}/category`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${masterToken}`,
      },
      body: JSON.stringify({ category: provider.category }),
    });
    expect(masterCatRes.status).toBe(200);

    // 4. Image upload endpoint accepts various image data URI formats
    const uploadRes = await fetch(`${baseUrl}/api/uploads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        dataUrl:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      }),
    });
    expect(uploadRes.status).toBe(200);
    const uploadBody = (await uploadRes.json()) as any;
    expect(uploadBody.file_url).toContain('data:image/png;base64,');

    // 5. Business admin creates a manual walk-in booking without linking customerId to the admin
    const manualBookingRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        provider_id: provider.id,
        provider_name: provider.name,
        service_name: 'Walk-In Consultation',
        customer_name: 'Walk-in Client',
        customer_phone: '+27 82 111 2222',
        customer_email: '',
        date: '2026-12-22',
        start_time: '11:00',
        end_time: '11:30',
        price: 550,
        metadata: { manual_booking: true },
      }),
    });
    expect(manualBookingRes.status).toBe(201);
    const manualBooking = (await manualBookingRes.json()) as any;
    expect(manualBooking.customer_name).toBe('Walk-in Client');
    expect(manualBooking.customer_id).toBeNull();

    // 6. Past/expired open slot with cutoffMinutes automatically disappears from GET /api/slots
    const prosRes = await fetch(`${baseUrl}/api/professionals?provider_id=${provider.id}`);
    const prosBody = (await prosRes.json()) as any;
    const pro = prosBody.items[0];

    const expiredSlot = await prisma.slot.create({
      data: {
        providerId: provider.id,
        professionalId: pro.id,
        date: '2020-01-01',
        startTime: '09:30',
        endTime: '10:00',
        cutoffMinutes: 15,
        status: 'open',
      },
    });

    const slotsQueryRes = await fetch(
      `${baseUrl}/api/slots?provider_id=${provider.id}&date=2020-01-01&status=open`,
    );
    expect(slotsQueryRes.status).toBe(200);
    const slotsQueryBody = (await slotsQueryRes.json()) as any;
    expect(slotsQueryBody.items.some((s: any) => s.id === expiredSlot.id)).toBe(false);

    // Clean up test manual booking
    await prisma.booking.deleteMany({ where: { id: manualBooking.id } });
  });

  it('enforces business registration lockdown, manual booking approval, no_show status, recurring bulk bookings, reporting & CSV export, support tickets, reviews, and notifications', async () => {
    const custLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sipho@bookit.com', password: 'Password123' }),
    });
    expect(custLogin.status).toBe(200);
    const { token: custToken, user: custUser } = (await custLogin.json()) as any;

    const createProvDenied = await fetch(`${baseUrl}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${custToken}` },
      body: JSON.stringify({ name: 'Unauthorized Self-Reg Business' }),
    });
    expect(createProvDenied.status).toBe(403);

    const ticketRes = await fetch(`${baseUrl}/api/support/tickets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'business',
        name: 'Raees Auto Dealership',
        email: 'raees.dealer@example.co.za',
        message: 'We would like to onboard our dealership with 4 service bays.',
      }),
    });
    expect(ticketRes.status).toBe(201);
    const ticketBody = (await ticketRes.json()) as any;
    expect(ticketBody.ticketId).toBeTruthy();

    const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@bookit.com', password: 'Password123' }),
    });
    const { token: adminToken } = (await adminLogin.json()) as any;
    const mineRes = await fetch(`${baseUrl}/api/providers/mine`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const { provider } = (await mineRes.json()) as any;

    const patchProvRes = await fetch(`${baseUrl}/api/providers/${provider.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        require_booking_approval: true,
        reminder_minutes_before: 60,
        booking_policy: 'Arrive 10 minutes early.',
        cancellation_policy: '24 hours notice required.',
      }),
    });
    expect(patchProvRes.status).toBe(200);
    const patchedProv = (await patchProvRes.json()) as any;
    expect(patchedProv.require_booking_approval).toBe(true);
    expect(patchedProv.reminder_minutes_before).toBe(60);

    // P1 contract: customer bookings require a real slot + service.
    const approvalProsRes = await fetch(`${baseUrl}/api/professionals?provider_id=${provider.id}`);
    const approvalPro = ((await approvalProsRes.json()) as any).items[0];
    const approvalSvcRes = await fetch(
      `${baseUrl}/api/services?provider_id=${provider.id}&active=true`,
    );
    const approvalServices = ((await approvalSvcRes.json()) as any).items as any[];
    // 30-minute fixture slot → pick a service that fits it entirely.
    const approvalService =
      approvalServices.find((s) => s.duration_minutes <= 30) || approvalServices[0];
    const approvalSlotDate = '2026-12-23';
    const staleApprovalSlot = await prisma.slot.findUnique({
      where: {
        providerId_professionalId_date_startTime: {
          providerId: provider.id,
          professionalId: approvalPro.id,
          date: approvalSlotDate,
          startTime: '14:00',
        },
      },
    });
    if (staleApprovalSlot) {
      await prisma.booking.deleteMany({ where: { slotId: staleApprovalSlot.id } });
      await prisma.slot.delete({ where: { id: staleApprovalSlot.id } });
    }
    const approvalSlot = await prisma.slot.create({
      data: {
        providerId: provider.id,
        professionalId: approvalPro.id,
        date: approvalSlotDate,
        startTime: '14:00',
        endTime: '14:30',
        status: 'open',
      },
    });

    const custBookRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${custToken}` },
      body: JSON.stringify({
        provider_id: provider.id,
        provider_name: provider.name,
        service_id: approvalService.id,
        service_name: approvalService.name,
        slot_id: approvalSlot.id,
        customer_name: 'Sipho Ndlovu',
        customer_email: 'sipho@bookit.com',
        date: approvalSlotDate,
        start_time: '14:00',
        end_time: '14:30',
        price: 650,
      }),
    });
    expect(custBookRes.status).toBe(201);
    const pendingBooking = (await custBookRes.json()) as any;
    expect(pendingBooking.status).toBe('pending');
    const approveRes = await fetch(`${baseUrl}/api/bookings/${pendingBooking.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ status: 'confirmed' }),
    });
    expect(approveRes.status).toBe(200);
    expect(((await approveRes.json()) as any).status).toBe('confirmed');

    const noShowRes = await fetch(`${baseUrl}/api/bookings/${pendingBooking.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ status: 'no_show' }),
    });
    expect(noShowRes.status).toBe(200);
    expect(((await noShowRes.json()) as any).status).toBe('no_show');

    await fetch(`${baseUrl}/api/bookings/${pendingBooking.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ status: 'completed' }),
    });

    // Release the fixture slot (the review flow below only needs the booking).
    await prisma.booking.update({ where: { id: pendingBooking.id }, data: { slotId: null } });
    await prisma.slot.deleteMany({ where: { id: approvalSlot.id } });

    const revRes = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${custToken}` },
      body: JSON.stringify({
        provider_id: provider.id,
        booking_id: pendingBooking.id,
        rating: 5,
        comment: 'Excellent service!',
      }),
    });
    expect(revRes.status).toBe(201);
    const review = (await revRes.json()) as any;
    expect(review.rating).toBe(5);

    const replyRes = await fetch(`${baseUrl}/api/reviews/${review.id}/reply`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ reply: 'Thank you Sipho!' }),
    });
    expect(replyRes.status).toBe(200);

    const bulkRes = await fetch(`${baseUrl}/api/bookings/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        provider_id: provider.id,
        items: [
          {
            service_name: 'Weekly Follow-up',
            customer_name: 'Hassen',
            customer_email: 'hassen@example.co.za',
            date: '2027-01-04',
            start_time: '10:00',
            end_time: '10:30',
            price: 650,
          },
          {
            service_name: 'Weekly Follow-up',
            customer_name: 'Hassen',
            customer_email: 'hassen@example.co.za',
            date: '2027-01-11',
            start_time: '10:00',
            end_time: '10:30',
            price: 650,
          },
        ],
      }),
    });
    expect(bulkRes.status).toBe(201);
    const bulkBody = (await bulkRes.json()) as any;
    expect(bulkBody.createdCount).toBe(2);

    const reportRes = await fetch(
      `${baseUrl}/api/bookings/report?provider_id=${provider.id}&from=2026-01-01&to=2027-02-01`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    expect(reportRes.status).toBe(200);
    const reportBody = (await reportRes.json()) as any;
    expect(reportBody.totals.total).toBeGreaterThan(0);

    const csvRes = await fetch(
      `${baseUrl}/api/bookings/report/export?provider_id=${provider.id}&from=2026-01-01&to=2027-02-01&section=clients`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    expect(csvRes.status).toBe(200);
    expect(await csvRes.text()).toContain('Total Billable (ZAR)');

    const notifRes = await fetch(`${baseUrl}/api/notifications`, {
      headers: { Authorization: `Bearer ${custToken}` },
    });
    expect(notifRes.status).toBe(200);

    // Business admin cannot browse directory or view other businesses/services (403)
    const adminBrowseRes = await fetch(`${baseUrl}/api/providers?status=published`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(adminBrowseRes.status).toBe(403);

    const otherProv = await prisma.provider.findFirst({
      where: { id: { not: provider.id } },
      select: { id: true },
    });
    expect(otherProv).toBeTruthy();

    const adminOtherProvRes = await fetch(`${baseUrl}/api/providers/${otherProv!.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(adminOtherProvRes.status).toBe(403);

    const adminOtherSvcRes = await fetch(
      `${baseUrl}/api/services?provider_id=${otherProv!.id}`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    expect(adminOtherSvcRes.status).toBe(403);

    const adminOwnProvRes = await fetch(`${baseUrl}/api/providers/${provider.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(adminOwnProvRes.status).toBe(200);

    await fetch(`${baseUrl}/api/providers/${provider.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ require_booking_approval: false }),
    });
    await prisma.review.deleteMany({ where: { id: review.id } });
    await prisma.booking.deleteMany({
      where: { id: { in: [pendingBooking.id, ...bulkBody.created.map((b: any) => b.id)] } },
    });
    await prisma.supportTicket.deleteMany({ where: { id: ticketBody.ticketId } });
    expect(custUser.id).toBeTruthy();
  });

  it('manages browser Web Push subscriptions per user (TimeTrack parity)', async () => {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sipho@bookit.com', password: 'Password123' }),
    });
    const { token } = (await loginRes.json()) as any;

    const unauthKey = await fetch(`${baseUrl}/api/notifications/web-push/public-key`);
    expect(unauthKey.status).toBe(401);

    const keyRes = await fetch(`${baseUrl}/api/notifications/web-push/public-key`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(keyRes.status).toBe(200);
    const { publicKey } = (await keyRes.json()) as any;
    expect(publicKey === null || typeof publicKey === 'string').toBe(true);

    const endpoint = `https://push.example.com/sub/bookit-test-${Date.now()}`;
    const subscribe = (auth: string, bearer: string) =>
      fetch(`${baseUrl}/api/notifications/web-push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
        body: JSON.stringify({
          endpoint,
          keys: { p256dh: 'BPtestp256dhkeyvalue0123456789abcdef', auth },
        }),
      });

    const subRes = await subscribe('testauthsecret', token);
    expect(subRes.status).toBe(200);
    const upsertRes = await subscribe('rotatedauthsecret', token);
    expect(upsertRes.status).toBe(200);
    const row = await prisma.webPushSubscription.findUnique({ where: { endpoint } });
    expect(row?.auth).toBe('rotatedauthsecret');
    expect(row?.isActive).toBe(true);

    // Another user's sign-out must never remove this subscription (scoped delete).
    const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@bookit.com', password: 'Password123' }),
    });
    const { token: adminToken } = (await adminLogin.json()) as any;
    const otherDelete = await fetch(`${baseUrl}/api/notifications/web-push`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ endpoint }),
    });
    expect(otherDelete.status).toBe(200);
    expect(await prisma.webPushSubscription.findUnique({ where: { endpoint } })).toBeTruthy();

    const delRes = await fetch(`${baseUrl}/api/notifications/web-push`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ endpoint }),
    });
    expect(delRes.status).toBe(200);
    expect(await prisma.webPushSubscription.findUnique({ where: { endpoint } })).toBeNull();
  });
});
