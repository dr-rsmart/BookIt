/**
 * Category-requirement availability primitives:
 * booking buffers, service-length fit, seat/place capacity, venue-event court
 * blocking, and per-category required booking details.
 */
import type { Prisma } from '@prisma/client';
import prisma from './prisma.js';
import { timesOverlap } from './overlap.js';

/** Adds minutes to an HH:mm time, clamped to 24:00. */
export function addMinutes(time: string, minutes: number): string {
  const [h, m] = String(time || '00:00').split(':').map(Number);
  const total = Math.min(24 * 60, Math.max(0, (h || 0) * 60 + (m || 0) + minutes));
  return String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
}

export interface BookedWindow {
  date: string;
  startTime: string;
  endTime: string;
  professionalId?: string | null;
}

/**
 * Business-wide buffer AFTER each booking. A candidate conflicts when it overlaps
 * an existing booking extended by the buffer, or when its own trailing buffer runs
 * into a later booking. Buffer 0 = plain overlap.
 * Example (15 min): 16:00–17:00 blocks any start before 17:15.
 */
export function conflictsWithBookings(
  candidate: { date: string; startTime: string; endTime: string },
  booked: BookedWindow[],
  bufferMinutes: number,
): boolean {
  const buffer = Math.max(0, Number(bufferMinutes) || 0);
  return booked.some(
    (b) =>
      b.date === candidate.date &&
      candidate.startTime < addMinutes(b.endTime, buffer) &&
      addMinutes(candidate.endTime, buffer) > b.startTime,
  );
}

/**
 * True when the union of availability windows covers [start, end) without gaps —
 * used so a 45-minute service only starts where the person is free for all 45 minutes.
 */
export function coversWindow(
  start: string,
  end: string,
  windows: Array<{ startTime: string; endTime: string }>,
): boolean {
  if (!(start < end)) return false;
  const relevant = windows
    .filter((w) => w.endTime > start && w.startTime < end)
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
  let cursor = start;
  for (const w of relevant) {
    if (w.startTime > cursor) return false;
    if (w.endTime > cursor) cursor = w.endTime;
    if (cursor >= end) return true;
  }
  return cursor >= end;
}

type SeatSlot = {
  startTime: string;
  endTime: string;
  capacity?: number | null;
  seatsBooked?: number | null;
  status?: string | null;
};

/**
 * Restaurant seats are pooled across the whole restaurant: every seat time opened for
 * the same period (any section) adds to that period's total. Returns, for a booking
 * window, the fewest seats left in any period it touches and that period's total.
 * Example: 40 seats at 18:00 with two parties of four → { remaining: 32, capacity: 40 }.
 */
export function pooledSeatsForWindow(
  slots: SeatSlot[],
  start: string,
  end: string,
): { remaining: number; capacity: number } | null {
  const periods = new Map<string, { remaining: number; capacity: number }>();
  for (const s of slots) {
    if (s.status === 'blocked' || !timesOverlap(start, end, s.startTime, s.endTime)) continue;
    const key = s.startTime + '-' + s.endTime;
    const cap = Math.max(1, s.capacity ?? 1);
    const left = Math.max(0, cap - Math.max(0, s.seatsBooked ?? 0));
    const p = periods.get(key) ?? { remaining: 0, capacity: 0 };
    p.remaining += left;
    p.capacity += cap;
    periods.set(key, p);
  }
  if (periods.size === 0) return null;
  let tightest: { remaining: number; capacity: number } | null = null;
  for (const p of periods.values()) {
    if (!tightest || p.remaining < tightest.remaining) tightest = p;
  }
  return tightest;
}

/** Fewest seats/places left across every interval a booking window touches. */
export function remainingSeatsForWindow(
  slots: Array<{ startTime: string; endTime: string; capacity?: number | null; seatsBooked?: number | null }>,
  start: string,
  end: string,
): number | null {
  const touched = slots.filter((s) => timesOverlap(start, end, s.startTime, s.endTime));
  if (touched.length === 0) return null;
  return Math.min(
    ...touched.map((s) => Math.max(0, Math.max(1, s.capacity ?? 1) - Math.max(0, s.seatsBooked ?? 0))),
  );
}

/**
 * Required booking details per category — applied identically to customer,
 * staff-entered and recurring bookings. Returns an error message or null.
 */
export function validateCategoryMetadata(
  templateId: string,
  meta: Record<string, unknown>,
): string | null {
  const filled = (key: string) => String(meta[key] ?? '').trim().length > 0;
  if (templateId === 'Home & Trade Services' && !filled('service_address')) {
    return 'A service address is required for this booking.';
  }
  if (
    templateId === 'Automotive' &&
    (!filled('vehicle_reg') || !filled('vehicle_vin') || !filled('odometer_km') || !filled('visit_reason'))
  ) {
    return 'Vehicle registration, VIN, mileage and reason for visit are all required.';
  }
  if (templateId === 'Restaurants & Cafes') {
    const party = Number(meta.party_size);
    if (!Number.isFinite(party) || party < 1) return 'Please enter your party size.';
  }
  return null;
}

/** Active (pending/confirmed) bookings for a provider on the given dates. */
export async function activeBookingWindows(providerId: string, dates: string[]) {
  if (dates.length === 0) return [];
  return prisma.booking.findMany({
    where: { providerId, date: { in: dates }, status: { in: ['pending', 'confirmed'] } },
    select: { date: true, startTime: true, endTime: true, professionalId: true },
  });
}

/** Published venue events for a provider on the given dates. */
export async function activeVenueEvents(providerId: string, dates: string[]) {
  if (dates.length === 0) return [];
  return prisma.venueEvent.findMany({
    where: { providerId, date: { in: dates }, status: 'published' },
  });
}

/** A court slot is unavailable while a published event occupies that court. */
export function courtBlockedByEvent(
  slot: { date: string; startTime: string; endTime: string; professionalId: string },
  events: Array<{ date: string; startTime: string; endTime: string; courtIds: string[] }>,
): boolean {
  return events.some(
    (e) =>
      e.date === slot.date &&
      e.courtIds.includes(slot.professionalId) &&
      timesOverlap(slot.startTime, slot.endTime, e.startTime, e.endTime),
  );
}

/** Minutes between two HH:mm times (0 when end <= start). */
export function minutesBetween(start: string, end: string): number {
  const toMin = (t: string) => {
    const [h, m] = String(t || '00:00').split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  };
  return Math.max(0, toMin(end) - toMin(start));
}

type Tx = Prisma.TransactionClient;

export class AvailabilityError extends Error {
  status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.status = status;
  }
}

/**
 * Exclusive (one person / one court) booking window:
 * 1. rejects overlaps with that person's other bookings, including the buffer after each;
 * 2. optionally requires open availability to cover the full window (customer flow);
 * 3. atomically claims every open slot the window touches so they leave sale.
 * Returns the claimed slot ids.
 */
export async function claimExclusiveWindow(
  tx: Tx,
  opts: {
    providerId: string;
    professionalId: string;
    date: string;
    startTime: string;
    endTime: string;
    bufferMinutes: number;
    requireCoverage: boolean;
    excludeBookingId?: string | null;
  },
): Promise<string[]> {
  const { providerId, professionalId, date, startTime, endTime } = opts;
  const dayBookings = await tx.booking.findMany({
    where: {
      providerId,
      professionalId,
      date,
      status: { in: ['pending', 'confirmed'] },
      ...(opts.excludeBookingId ? { id: { not: opts.excludeBookingId } } : {}),
    },
    select: { date: true, startTime: true, endTime: true },
  });
  if (conflictsWithBookings({ date, startTime, endTime }, dayBookings, opts.bufferMinutes)) {
    throw new AvailabilityError(
      'This time overlaps another booking or the business buffer. Please pick another time.',
    );
  }
  const openSlots = await tx.slot.findMany({
    where: {
      providerId,
      professionalId,
      date,
      status: 'open',
      startTime: { lt: endTime },
      endTime: { gt: startTime },
    },
    orderBy: { startTime: 'asc' },
  });
  const exclusive = openSlots.filter((s) => (s.capacity ?? 1) <= 1);
  if (opts.requireCoverage && !coversWindow(startTime, endTime, exclusive)) {
    throw new AvailabilityError(
      'Not free for the full length of this service at that time. Please pick another time.',
    );
  }
  if (exclusive.length === 0) return [];
  const ids = exclusive.map((s) => s.id);
  const claimed = await tx.slot.updateMany({
    where: { id: { in: ids }, status: 'open' },
    data: { status: 'booked' },
  });
  if (claimed.count !== ids.length) {
    throw new AvailabilityError('This time slot has just been taken. Please pick another slot.');
  }
  return ids;
}

/**
 * Seat/place pooling (restaurant seats, class places): consumes `seats` on every
 * interval the window touches in the same pool; partly filled times stay open.
 */
export async function claimSeats(
  tx: Tx,
  opts: {
    providerId: string;
    professionalId: string | null;
    date: string;
    startTime: string;
    endTime: string;
    seats: number;
    requireCoverage: boolean;
    fullMessage: string;
    /** Staff custom-time bookings: when no seats were opened at that time, hold nothing. */
    allowNoSlots?: boolean;
  },
): Promise<string[]> {
  const windowSlots = await tx.slot.findMany({
    where: {
      providerId: opts.providerId,
      ...(opts.professionalId ? { professionalId: opts.professionalId } : {}),
      date: opts.date,
      status: { in: ['open', 'booked'] },
      startTime: { lt: opts.endTime },
      endTime: { gt: opts.startTime },
    },
  });
  if (windowSlots.length === 0 && opts.allowNoSlots) return [];
  if (
    windowSlots.length === 0 ||
    (opts.requireCoverage && !coversWindow(opts.startTime, opts.endTime, windowSlots))
  ) {
    throw new AvailabilityError(opts.fullMessage);
  }
  const ids: string[] = [];
  for (const ws of windowSlots) {
    const cap = Math.max(1, ws.capacity ?? 1);
    const claimed = await tx.slot.updateMany({
      where: { id: ws.id, status: { in: ['open', 'booked'] }, seatsBooked: { lte: cap - opts.seats } },
      data: { seatsBooked: { increment: opts.seats } },
    });
    if (claimed.count === 0) throw new AvailabilityError(opts.fullMessage);
    ids.push(ws.id);
  }
  for (const id of ids) {
    const fresh = await tx.slot.findUnique({ where: { id } });
    if (fresh && fresh.seatsBooked >= Math.max(1, fresh.capacity ?? 1)) {
      await tx.slot.update({ where: { id }, data: { status: 'booked' } });
    }
  }
  return ids;
}

/**
 * Restaurant reservation: takes `seats` from the restaurant-wide pool for every
 * period the reservation length touches. Within a period the party is taken from
 * the seat time(s) with the most room, so sections never double-count capacity.
 * Returns exactly how many seats came from each seat time (used on cancel).
 */
export async function claimPooledSeats(
  tx: Tx,
  opts: {
    providerId: string;
    date: string;
    startTime: string;
    endTime: string;
    seats: number;
    fullMessage: string;
    allowNoSlots?: boolean;
  },
): Promise<Array<{ id: string; seats: number }>> {
  const windowSlots = await tx.slot.findMany({
    where: {
      providerId: opts.providerId,
      date: opts.date,
      status: { in: ['open', 'booked'] },
      startTime: { lt: opts.endTime },
      endTime: { gt: opts.startTime },
    },
  });
  if (windowSlots.length === 0) {
    if (opts.allowNoSlots) return [];
    throw new AvailabilityError(opts.fullMessage);
  }
  const periods = new Map<string, typeof windowSlots>();
  for (const s of windowSlots) {
    const key = s.startTime + '-' + s.endTime;
    periods.set(key, [...(periods.get(key) ?? []), s]);
  }
  const claims: Array<{ id: string; seats: number }> = [];
  for (const group of periods.values()) {
    const room = (s: (typeof group)[number]) => Math.max(0, Math.max(1, s.capacity ?? 1) - s.seatsBooked);
    if (group.reduce((sum, s) => sum + room(s), 0) < opts.seats) {
      throw new AvailabilityError(opts.fullMessage);
    }
    let needed = opts.seats;
    for (const s of [...group].sort((a, b) => room(b) - room(a))) {
      if (needed <= 0) break;
      const take = Math.min(needed, room(s));
      if (take <= 0) continue;
      const cap = Math.max(1, s.capacity ?? 1);
      const claimed = await tx.slot.updateMany({
        where: { id: s.id, status: { in: ['open', 'booked'] }, seatsBooked: { lte: cap - take } },
        data: { seatsBooked: { increment: take } },
      });
      if (claimed.count === 0) throw new AvailabilityError(opts.fullMessage);
      claims.push({ id: s.id, seats: take });
      needed -= take;
      if (s.seatsBooked + take >= cap) {
        await tx.slot.update({ where: { id: s.id }, data: { status: 'booked' } });
      }
    }
  }
  return claims;
}

/**
 * "Any available" staff booking: assigns the first active person who offers the
 * service and is free (bookings + buffer + venue events) for the whole window.
 * Returns null when the business has nobody eligible (booking stays unassigned);
 * throws when people exist but none is free.
 */
export async function pickFreeProfessional(
  tx: Tx,
  opts: {
    providerId: string;
    serviceId: string | null;
    date: string;
    startTime: string;
    endTime: string;
    bufferMinutes: number;
    events?: Array<{ date: string; startTime: string; endTime: string; courtIds: string[] }>;
  },
): Promise<{ id: string; name: string } | null> {
  const pros = await tx.professional.findMany({
    where: { providerId: opts.providerId, active: true },
    orderBy: { createdAt: 'asc' },
    select: { id: true, name: true, serviceIds: true },
  });
  let eligible = pros;
  if (opts.serviceId) {
    const svc = await tx.service.findUnique({
      where: { id: opts.serviceId },
      select: { professionalIds: true },
    });
    const svcPros = svc?.professionalIds ?? [];
    eligible = pros.filter(
      (p) =>
        svcPros.length === 0 ||
        svcPros.includes(p.id) ||
        (p.serviceIds ?? []).length === 0 ||
        (p.serviceIds ?? []).includes(opts.serviceId as string),
    );
  }
  if (eligible.length === 0) return null;
  const bookings = await tx.booking.findMany({
    where: {
      providerId: opts.providerId,
      date: opts.date,
      professionalId: { in: eligible.map((p) => p.id) },
      status: { in: ['pending', 'confirmed'] },
    },
    select: { date: true, startTime: true, endTime: true, professionalId: true },
  });
  const window = { date: opts.date, startTime: opts.startTime, endTime: opts.endTime };
  const free = eligible.find(
    (p) =>
      !conflictsWithBookings(
        window,
        bookings.filter((b) => b.professionalId === p.id),
        opts.bufferMinutes,
      ) && !(opts.events && courtBlockedByEvent({ ...window, professionalId: p.id }, opts.events)),
  );
  if (!free) {
    throw new AvailabilityError(
      'Nobody is free for that whole time. Pick another time or choose a specific person.',
    );
  }
  return { id: free.id, name: free.name };
}

/**
 * Releases everything a booking holds: pooled seats/places, every covered slot of a
 * multi-slot service, and the primary slot. Safe to call for any booking.
 */
export async function releaseBookingHold(
  tx: Tx,
  booking: { id: string; slotId: string | null; metadata: unknown },
): Promise<string[]> {
  const meta =
    booking.metadata && typeof booking.metadata === 'object' && !Array.isArray(booking.metadata)
      ? (booking.metadata as Record<string, unknown>)
      : {};
  const capIds = Array.isArray(meta.capacity_slot_ids)
    ? (meta.capacity_slot_ids as unknown[]).map(String)
    : [];
  // Pooled restaurant claims record exactly how many seats came from each seat time.
  const claimSeatsById = new Map<string, number>();
  if (Array.isArray(meta.capacity_claims)) {
    for (const c of meta.capacity_claims as Array<Record<string, unknown>>) {
      if (c && typeof c.id === 'string') claimSeatsById.set(c.id, Math.max(0, Number(c.seats) || 0));
    }
  }
  if (capIds.length > 0) {
    const defaultSeats = Math.max(1, Math.round(Number(meta.party_size) || 1));
    for (const sid of capIds) {
      const sl = await tx.slot.findUnique({ where: { id: sid } });
      if (!sl) continue;
      const seats = claimSeatsById.get(sid) ?? defaultSeats;
      const nextSeats = Math.max(0, (sl.seatsBooked ?? 0) - seats);
      const cap = Math.max(1, sl.capacity ?? 1);
      await tx.slot.update({
        where: { id: sid },
        data: {
          seatsBooked: nextSeats,
          status: sl.status === 'blocked' ? 'blocked' : nextSeats < cap ? 'open' : sl.status,
          bookingId: sl.bookingId === booking.id ? null : sl.bookingId,
        },
      });
    }
    return capIds;
  }
  const covered = Array.isArray(meta.covered_slot_ids)
    ? (meta.covered_slot_ids as unknown[]).map(String)
    : [];
  const ids = [...new Set([...(booking.slotId ? [booking.slotId] : []), ...covered])];
  if (ids.length > 0) {
    await tx.slot.updateMany({
      where: { id: { in: ids }, status: 'booked' },
      data: { status: 'open', bookingId: null },
    });
  }
  return ids;
}


