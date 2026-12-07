/**
 * Provider Reporting & CSV Helper
 * -------------------------------
 * Computes date-range booking aggregates, no-show & cancellation rates,
 * busy-hour histogram, and repeat-client billing summaries.
 */

import prisma from './prisma.js';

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

  const clients = Array.from(clientMap.values()).sort(
    (a, b) => b.visits - a.visits || b.revenue - a.revenue,
  );
  const repeatClientCount = clients.filter((c) => c.visits > 1).length;

  return {
    from: fromDate,
    to: toDate,
    totals,
    uniqueClients: clients.length,
    repeatClientCount,
    byDay: Array.from(dayMap.values()),
    byHour: hourCounts,
    clients: clients.slice(0, 200),
    bookings,
  };
}
