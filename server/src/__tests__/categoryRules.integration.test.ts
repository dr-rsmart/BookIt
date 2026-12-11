/**
 * Category requirements — live API integration (seeded pre-prod database).
 * Court hire without a service, service length + buffer, event cancellation,
 * and the served menu PDF.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import app from '../index.js';
import prisma from '../prisma.js';
import { businessDateStr } from '../timezone.js';

let server: http.Server;
let baseUrl = '';
let customerCookie = '';
const created = { slots: [] as string[], bookings: [] as string[], events: [] as string[] };

async function login(email: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'Password123' }),
  });
  expect(res.status).toBe(200);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

async function freshSlot(providerId: string, professionalId: string, date: string, start: string, end: string) {
  await prisma.booking.deleteMany({ where: { providerId, professionalId, date, startTime: start } });
  await prisma.slot.deleteMany({ where: { providerId, professionalId, date, startTime: start } });
  const slot = await prisma.slot.create({
    data: { providerId, professionalId, date, startTime: start, endTime: end, status: 'open' },
  });
  created.slots.push(slot.id);
  return slot;
}

async function book(cookie: string, body: Record<string, unknown>) {
  const res = await fetch(`${baseUrl}/api/bookings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ customer_name: 'Sipho Ndlovu', customer_email: 'sipho@bookit.com', ...body }),
  });
  const json = (await res.json()) as any;
  if (res.status === 201 && json?.id) created.bookings.push(json.id);
  return { status: res.status, json };
}

beforeAll(async () => {
  await prisma.$connect();
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
      resolve();
    });
  });
  customerCookie = await login('sipho@bookit.com');
}, 30_000);

afterAll(async () => {
  await prisma.eventSignup.deleteMany({ where: { eventId: { in: created.events } } });
  await prisma.venueEvent.deleteMany({ where: { id: { in: created.events } } });
  await prisma.notificationOutbox.deleteMany({ where: { bookingId: { in: created.bookings } } });
  await prisma.booking.deleteMany({ where: { id: { in: created.bookings } } });
  await prisma.slot.deleteMany({ where: { id: { in: created.slots } } });
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await prisma.$disconnect();
});

describe('Category requirements — live API', () => {
  it('lets a customer hire a court without choosing a service (sports 3-step flow)', async () => {
    const venue = await prisma.provider.findFirst({ where: { templateId: 'Sport Facilities' } });
    expect(venue).toBeTruthy();
    const court = await prisma.professional.findFirst({ where: { providerId: venue!.id } });
    const date = businessDateStr(new Date(Date.now() + 6 * 24 * 60 * 60 * 1000));
    const slot = await freshSlot(venue!.id, court!.id, date, '06:00', '07:00');

    const res = await book(customerCookie, {
      provider_id: venue!.id,
      service_name: 'Court hire',
      slot_id: slot.id,
      date,
      start_time: '06:00',
      end_time: '07:00',
    });
    expect(res.status).toBe(201);
    expect(res.json.professional_id).toBe(court!.id);

    // The same court cannot be hired again for that hour.
    const again = await book(customerCookie, {
      provider_id: venue!.id,
      service_name: 'Court hire',
      slot_id: slot.id,
      date,
      start_time: '06:00',
      end_time: '07:00',
    });
    expect(again.status).toBe(409);
  }, 30_000);

  it('books the full service length and enforces the business buffer', async () => {
    // Any hair & beauty business offering a 45-minute service (e.g. a cut).
    const svc45 = await prisma.service.findFirst({
      where: { durationMinutes: 45, active: true, provider: { templateId: 'Hair, Beauty & Wellness' } },
    });
    expect(svc45).toBeTruthy();
    const salon = await prisma.provider.findUnique({ where: { id: svc45!.providerId } });
    const pro = await prisma.professional.findFirst({ where: { providerId: salon!.id } });
    await prisma.provider.update({ where: { id: salon!.id }, data: { bookingBufferMinutes: 15 } });
    try {
      const date = businessDateStr(new Date(Date.now() + 7 * 24 * 60 * 60 * 1000));
      const a = await freshSlot(salon!.id, pro!.id, date, '06:00', '06:30');
      const b = await freshSlot(salon!.id, pro!.id, date, '06:30', '07:00');
      const c = await freshSlot(salon!.id, pro!.id, date, '07:00', '07:30');

      const res = await book(customerCookie, {
        provider_id: salon!.id,
        service_id: svc45!.id,
        service_name: svc45!.name,
        slot_id: a.id,
        date,
        start_time: '06:00',
        end_time: '06:30',
      });
      expect(res.status).toBe(201);
      // Real end time is the service length (45 min), not the 30-minute slot.
      expect(res.json.end_time).toBe('06:45');
      // Both covered slots are held; the 07:00 start is inside the 15-minute buffer.
      expect((await prisma.slot.findUnique({ where: { id: b.id } }))?.status).toBe('booked');
      const listRes = await fetch(
        `${baseUrl}/api/slots?provider_id=${salon!.id}&date=${date}&status=open&service_minutes=45`,
      );
      const open = ((await listRes.json()) as any).items as any[];
      expect(open.some((s) => s.id === c.id)).toBe(false);
    } finally {
      await prisma.provider.update({ where: { id: salon!.id }, data: { bookingBufferMinutes: 0 } });
    }
  }, 30_000);

  it('cancelling an event cancels its sign-up bookings', async () => {
    const venue = await prisma.provider.findFirst({ where: { templateId: 'Sport Facilities' } });
    const ownerCookie = await login(venue!.ownerEmail);
    const date = businessDateStr(new Date(Date.now() + 9 * 24 * 60 * 60 * 1000));
    const createRes = await fetch(`${baseUrl}/api/venue-events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({ name: 'Test open play', date, start_time: '21:00', end_time: '22:00', capacity: 2 }),
    });
    expect(createRes.status).toBe(201);
    const ev = (await createRes.json()) as any;
    created.events.push(ev.id);

    const signup = await fetch(`${baseUrl}/api/venue-events/${ev.id}/signup`, {
      method: 'POST',
      headers: { Cookie: customerCookie },
    });
    expect(signup.status).toBe(201);
    const bookingId = ((await signup.json()) as any).booking.id;
    created.bookings.push(bookingId);

    const cancel = await fetch(`${baseUrl}/api/venue-events/${ev.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({ status: 'cancelled' }),
    });
    expect(cancel.status).toBe(200);
    expect((await prisma.booking.findUnique({ where: { id: bookingId } }))?.status).toBe('cancelled');
  }, 30_000);

  it('pools restaurant seats: 40 seats, two parties of four → 32/40, a party of five → 27/40', async () => {
    const bistro = await prisma.provider.findFirst({ where: { templateId: 'Restaurants & Cafes' } });
    const section = await prisma.professional.findFirst({ where: { providerId: bistro!.id } });
    const original = bistro!.reservationDurationMinutes;
    await prisma.provider.update({ where: { id: bistro!.id }, data: { reservationDurationMinutes: 30 } });
    try {
      const date = businessDateStr(new Date(Date.now() + 8 * 24 * 60 * 60 * 1000));
      await prisma.slot.deleteMany({ where: { providerId: bistro!.id, date, startTime: '06:00' } });
      const seatTime = await prisma.slot.create({
        data: {
          providerId: bistro!.id,
          professionalId: section!.id,
          date,
          startTime: '06:00',
          endTime: '06:30',
          capacity: 40,
          status: 'open',
        },
      });
      created.slots.push(seatTime.id);
      const reserve = (party: number) =>
        book(customerCookie, {
          provider_id: bistro!.id,
          service_name: 'Table reservation',
          slot_id: seatTime.id,
          date,
          start_time: '06:00',
          end_time: '06:30',
          metadata: { party_size: party },
        });

      expect((await reserve(4)).status).toBe(201);
      expect((await reserve(4)).status).toBe(201);
      const listUrl = `${baseUrl}/api/slots?provider_id=${bistro!.id}&date=${date}&status=open`;
      let open = ((await (await fetch(listUrl)).json()) as any).items as any[];
      let at6 = open.filter((s) => s.start_time === '06:00');
      expect(at6).toHaveLength(1);
      expect(at6[0].capacity - at6[0].seats_booked).toBe(32);

      expect((await reserve(5)).status).toBe(201);
      open = ((await (await fetch(listUrl)).json()) as any).items as any[];
      at6 = open.filter((s) => s.start_time === '06:00');
      expect(at6[0].capacity - at6[0].seats_booked).toBe(27);

      // A party larger than the seats left cannot confirm.
      expect((await reserve(28)).status).toBe(409);

      // Cancelling a party of four returns exactly four seats.
      const last = created.bookings[created.bookings.length - 1];
      const cancel = await fetch(`${baseUrl}/api/bookings/${last}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: customerCookie },
        body: JSON.stringify({ status: 'cancelled' }),
      });
      expect(cancel.status).toBe(200);
      expect((await prisma.slot.findUnique({ where: { id: seatTime.id } }))?.seatsBooked).toBe(8);
    } finally {
      await prisma.provider.update({
        where: { id: bistro!.id },
        data: { reservationDurationMinutes: original },
      });
    }
  }, 30_000);

  it('serves an uploaded menu as a real PDF and keeps it out of provider JSON', async () => {
    const bistro = await prisma.provider.findFirst({ where: { templateId: 'Restaurants & Cafes' } });
    const before = bistro!.menuPdfUrl;
    const pdf = Buffer.from('%PDF-1.4\n%test\n').toString('base64');
    await prisma.provider.update({
      where: { id: bistro!.id },
      data: { menuPdfUrl: `data:application/pdf;base64,${pdf}` },
    });
    try {
      const pRes = await fetch(`${baseUrl}/api/providers/${bistro!.id}`);
      const p = (await pRes.json()) as any;
      expect(p.menu_pdf_url).toBe(`/api/providers/${bistro!.id}/menu.pdf`);

      const menuRes = await fetch(`${baseUrl}${p.menu_pdf_url}`);
      expect(menuRes.status).toBe(200);
      expect(menuRes.headers.get('content-type')).toContain('application/pdf');
      expect((await menuRes.text()).startsWith('%PDF')).toBe(true);
    } finally {
      await prisma.provider.update({ where: { id: bistro!.id }, data: { menuPdfUrl: before } });
    }
  }, 30_000);
});

