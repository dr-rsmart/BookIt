/**
 * Provider Reporting & CSV Helper
 * -------------------------------
 * Computes date-range booking aggregates, no-show & cancellation rates,
 * busy-hour histogram, and repeat-client billing summaries.
 */

import prisma from './prisma.js';
import { inferTemplateId } from './serializers.js';

export function csvEscape(val: unknown): string {
  const s = val == null ? '' : String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export async function computeProviderReport(providerId: string, fromDate: string, toDate: string) {
  const bookings = await prisma.booking.findMany({
    where: {
      providerId,
      date: { gte: fromDate, lte: toDate },
    },
    orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
    take: 5000,
  });

  const provider = await prisma.provider.findUnique({
    where: { id: providerId },
    select: { category: true, templateId: true, dailyVehicleLimit: true },
  });
  const templateId = inferTemplateId(provider?.category, provider?.templateId);

  // Pooled capacity (restaurant seat times, group classes) and venue events in range.
  const [capacitySlots, events] = await Promise.all([
    prisma.slot.findMany({
      where: { providerId, date: { gte: fromDate, lte: toDate }, capacity: { gt: 1 } },
      select: { capacity: true, seatsBooked: true },
    }),
    prisma.venueEvent.findMany({
      where: { providerId, date: { gte: fromDate, lte: toDate }, status: 'published' },
      include: { _count: { select: { signups: true } } },
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
    }),
  ]);
  const seatsOffered = capacitySlots.reduce((s, sl) => s + Math.max(1, sl.capacity ?? 1), 0);
  const seatsFilled = capacitySlots.reduce((s, sl) => s + Math.max(0, sl.seatsBooked ?? 0), 0);

  // Category requirement: booking count stays separate from seats/places filled.
  const capacity = {
    guests: 0,
    participants: 0,
    vehicles: 0,
    vehiclesByDay: [] as Array<{ date: string; count: number; limit: number; remaining: number | null }>,
    seatsOffered,
    seatsFilled,
    seatsRemaining: Math.max(0, seatsOffered - seatsFilled),
    events: events.map((e) => ({
      id: e.id,
      name: e.name,
      date: e.date,
      capacity: e.capacity,
      filled: e._count.signups,
      remaining: Math.max(0, e.capacity - e._count.signups),
    })),
  };
  const vehicleDayMap = new Map<string, number>();

  const totals = {
    total: bookings.length,
    pending: 0,
    confirmed: 0,
    completed: 0,
    cancelled: 0,
    no_show: 0,
    revenue: 0,
    noShowRate: 0,
    cancellationRate: 0,
  };

  const dayMap = new Map<
    string,
    { date: string; count: number; completed: number; cancelled: number; no_show: number; revenue: number }
  >();
  const hourCounts = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}:00`,
    count: 0,
  }));
  const clientMap = new Map<
    string,
    {
      key: string;
      name: string;
      email: string;
      phone: string;
      visits: number;
      completed: number;
      cancelled: number;
      no_show: number;
      revenue: number;
      firstVisit: string;
      lastVisit: string;
    }
  >();

  for (const b of bookings) {
    const st = b.status as keyof typeof totals;
    if (typeof totals[st] === 'number') {
      (totals[st] as number) += 1;
    }
    const priceNum = b.price != null ? Number(b.price) : 0;
    if (b.status === 'completed') {
      totals.revenue += priceNum;
    }

    let dayEntry = dayMap.get(b.date);
    if (!dayEntry) {
      dayEntry = { date: b.date, count: 0, completed: 0, cancelled: 0, no_show: 0, revenue: 0 };
      dayMap.set(b.date, dayEntry);
    }
    dayEntry.count += 1;
    if (b.status === 'completed') {
      dayEntry.completed += 1;
      dayEntry.revenue += priceNum;
    } else if (b.status === 'cancelled') {
      dayEntry.cancelled += 1;
    } else if (b.status === 'no_show') {
      dayEntry.no_show += 1;
    }

    if (b.status !== 'cancelled') {
      const meta =
        b.metadata && typeof b.metadata === 'object' && !Array.isArray(b.metadata)
          ? (b.metadata as Record<string, unknown>)
          : {};
      const isPlaceBooking =
        Boolean(meta.event_id) ||
        (Array.isArray(meta.capacity_slot_ids) && meta.capacity_slot_ids.length > 0);
      if (templateId === 'Restaurants & Cafes') {
        capacity.guests += Math.max(1, Math.round(Number(meta.party_size) || 1));
      } else if (isPlaceBooking) {
        // Only class/event places count as participants — private sessions do not.
        capacity.participants += 1;
      } else if (templateId === 'Automotive') {
        capacity.vehicles += 1;
        vehicleDayMap.set(b.date, (vehicleDayMap.get(b.date) || 0) + 1);
      }
      const hr = parseInt(String(b.startTime || '00:00').split(':')[0], 10);
      if (!Number.isNaN(hr) && hr >= 0 && hr < 24) {
        hourCounts[hr].count += 1;
      }
    }

    const clientKey = (b.customerEmail || b.customerPhone || b.customerName || b.id)
      .toLowerCase()
      .trim();
    let cEntry = clientMap.get(clientKey);
    if (!cEntry) {
      cEntry = {
        key: clientKey,
        name: b.customerName,
        email: b.customerEmail,
        phone: b.customerPhone || '',
        visits: 0,
        completed: 0,
        cancelled: 0,
        no_show: 0,
        revenue: 0,
        firstVisit: b.date,
        lastVisit: b.date,
      };
      clientMap.set(clientKey, cEntry);
    }
    if (b.customerName && !cEntry.name) cEntry.name = b.customerName;
    if (b.customerPhone && !cEntry.phone) cEntry.phone = b.customerPhone;
    cEntry.visits += 1;
    if (b.status === 'completed') {
      cEntry.completed += 1;
      cEntry.revenue += priceNum;
    } else if (b.status === 'cancelled') {
      cEntry.cancelled += 1;
    } else if (b.status === 'no_show') {
      cEntry.no_show += 1;
    }
    if (b.date < cEntry.firstVisit) cEntry.firstVisit = b.date;
    if (b.date > cEntry.lastVisit) cEntry.lastVisit = b.date;
  }

  if (totals.total > 0) {
    totals.noShowRate = Math.round((totals.no_show / totals.total) * 1000) / 10;
    totals.cancellationRate = Math.round((totals.cancelled / totals.total) * 1000) / 10;
  }

  const vehicleLimit = Math.max(0, provider?.dailyVehicleLimit ?? 0);
  capacity.vehiclesByDay = Array.from(vehicleDayMap, ([date, count]) => ({
    date,
    count,
    limit: vehicleLimit,
    remaining: vehicleLimit > 0 ? Math.max(0, vehicleLimit - count) : null,
  })).sort((a, b) => a.date.localeCompare(b.date));

  const clients = Array.from(clientMap.values()).sort(
    (a, b) => b.visits - a.visits || b.revenue - a.revenue,
  );
  const repeatClientCount = clients.filter((c) => c.visits > 1).length;

  return {
    from: fromDate,
    to: toDate,
    totals,
    capacity,
    uniqueClients: clients.length,
    repeatClientCount,
    byDay: Array.from(dayMap.values()),
    byHour: hourCounts,
    clients: clients.slice(0, 200),
    bookings,
  };
}
