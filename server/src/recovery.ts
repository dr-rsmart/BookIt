/**
 * Failure Detection & Service Recovery (>90% plan, WS1/WS3)
 * ----------------------------------------------------------
 * Detects at-risk and failed bookings, raises incidents, and reaches the
 * customer with a one-tap rebook BEFORE they're stranded — plus provider and
 * ops alerts. The service-recovery-paradox lever.
 */

import prisma from './prisma.js';
import { businessNow, businessDateStr, businessTimeToEpoch } from './timezone.js';
import { notifyUser, queueOpsAlert, flushOpsDigest } from './notifications.js';
import { bookingManagePath } from './signedLinks.js';
import { buildBookingEmailContext } from './bookingEmail.js';

const OPS_EMAIL = process.env.OPS_ALERT_EMAIL || 'admin@smartpatel.tech';

type IncidentBooking = {
  id: string;
  providerId: string;
  providerName: string;
  customerId: string | null;
  customerName: string;
  customerEmail: string;
  customerPhone?: string | null;
  serviceName: string;
  serviceId?: string | null;
  professionalName?: string | null;
  date: string;
  startTime: string;
  endTime: string;
  price?: unknown;
  notes?: string | null;
  metadata?: unknown;
};

async function nextOpenSlot(providerId: string, serviceId?: string | null) {
  const { dateStr } = businessNow();
  const slots = await prisma.slot.findMany({
    where: {
      providerId,
      status: 'open',
      date: { gte: dateStr },
      ...(serviceId ? { serviceId } : {}),
    },
    orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
    take: 30,
  });
  return slots[0] || null;
}

/**
 * Raises (or reuses) an incident and triggers recovery. `provider_unconfirmed`
 * is a gentle pre-appointment heads-up; other types are full apology + rebook.
 */
export async function raiseIncident(
  booking: IncidentBooking,
  type: string,
  detail: string,
): Promise<boolean> {
  const existing = await prisma.bookingIncident.findFirst({
    where: { bookingId: booking.id, type, status: { in: ['open', 'recovering'] } },
  });
  if (existing) return false;

  await prisma.bookingIncident.create({
    data: {
      bookingId: booking.id,
      providerId: booking.providerId,
      customerId: booking.customerId,
      type,
      detail,
      status: 'recovering',
    },
  });

  const gentle = type === 'provider_unconfirmed';
  const next = gentle ? null : await nextOpenSlot(booking.providerId, booking.serviceId);
  const rebookPath = next
    ? `/providers/${booking.providerId}/book?slot=${next.id}`
    : `/providers/${booking.providerId}`;
  const ctx = buildBookingEmailContext(booking, 'customer', 'cancelled', {
    managePath: bookingManagePath(booking),
  });

  void notifyUser({
    userId: booking.customerId,
    email: booking.customerEmail,
    type: gentle ? 'booking_at_risk' : 'booking_recovery',
    title: gentle
      ? `Confirming your ${booking.serviceName} appointment`
      : `Let's fix your ${booking.serviceName} appointment`,
    body: gentle
      ? `We're confirming your ${booking.date} ${booking.startTime} appointment at ${booking.providerName} with the business. You'll get a confirmation shortly.`
      : `Sorry — there's a problem with your ${booking.date} ${booking.startTime} appointment at ${booking.providerName}. We've flagged it to the business and you can rebook in one tap.`,
    data: {
      bookingId: booking.id,
      providerId: booking.providerId,
      path: gentle ? bookingManagePath(booking) : rebookPath,
      rows: ctx.rows,
      intro: gentle ? 'We are confirming with the business.' : 'We are sorry for the disruption — rebook below.',
      ctaLabel: gentle ? 'View booking' : 'Rebook now',
    },
    redundant: !gentle,
  });

  void notifyUser({
    providerId: booking.providerId,
    type: 'booking_incident_provider',
    title: gentle
      ? `Please confirm: ${booking.customerName} at ${booking.startTime}`
      : `Action needed: ${booking.customerName} (${type})`,
    body: detail,
    data: { bookingId: booking.id, providerId: booking.providerId, path: '/dashboard/bookings' },
  });

  queueOpsAlert(
    `Incident ${type}: ${booking.providerName} — ${booking.customerName}, ${booking.date} ${booking.startTime} (booking ${booking.id}). ${detail}`,
  );
  return true;
}

/** Provider day-of schedule reminder + confirm prompt (once per provider/day). */
async function providerDayReminders(dateStr: string): Promise<void> {
  const todays = await prisma.booking.findMany({
    where: { date: dateStr, status: { in: ['pending', 'confirmed'] }, dayReminderSentAt: null },
    select: { id: true, providerId: true },
    take: 200,
  });
  const byProvider = new Map<string, string[]>();
  for (const b of todays) {
    byProvider.set(b.providerId, [...(byProvider.get(b.providerId) || []), b.id]);
  }
  for (const [providerId, ids] of byProvider) {
    await prisma.booking.updateMany({
      where: { id: { in: ids } },
      data: { dayReminderSentAt: new Date() },
    });
    void notifyUser({
      providerId,
      type: 'provider_day_schedule',
      title: `You have ${ids.length} appointment${ids.length === 1 ? '' : 's'} today`,
      body: "Open your dashboard to review today's schedule and confirm attendance.",
      data: { providerId, path: '/dashboard/bookings' },
    });
  }
}

export async function runRecoveryTick(): Promise<void> {
  const { dateStr, timeStr } = businessNow();
  const nowMs = Date.now();
  const MAX_NEW_INCIDENTS = 10;
  let created = 0;

  await providerDayReminders(dateStr);

  // At-risk: confirmed, starting within 2h, provider hasn't explicitly confirmed.
  const horizon = businessDateStr(new Date(nowMs + 2 * 24 * 60 * 60 * 1000));
  const soon = await prisma.booking.findMany({
    where: {
      status: 'confirmed',
      providerConfirmedAt: null,
      atRiskNotifiedAt: null,
      date: { gte: dateStr, lte: horizon },
    },
    take: 50,
  });
  for (const b of soon) {
    if (created >= MAX_NEW_INCIDENTS) break;
    const startEpoch = businessTimeToEpoch(b.date, b.startTime);
    if (Number.isNaN(startEpoch)) continue;
    const msUntil = startEpoch - nowMs;
    if (msUntil <= 0 || msUntil > 2 * 60 * 60 * 1000) continue;
    await prisma.booking.update({ where: { id: b.id }, data: { atRiskNotifiedAt: new Date() } });
    if (
      await raiseIncident(b, 'provider_unconfirmed', 'Provider has not confirmed attendance within 2h of start.')
    ) {
      created++;
    }
  }

  // Unserved: RECENT (<=48h) past-end bookings still confirmed & unconfirmed.
  // The lower date bound prevents blasting ancient historical backlog on boot.
  const cutoff = businessDateStr(new Date(nowMs - 48 * 60 * 60 * 1000));
  const past = await prisma.booking.findMany({
    where: {
      status: 'confirmed',
      providerConfirmedAt: null,
      arrivedAt: null,
      date: { gte: cutoff },
      OR: [{ date: { lt: dateStr } }, { date: dateStr, endTime: { lte: timeStr } }],
    },
    take: 50,
  });
  for (const b of past) {
    if (created >= MAX_NEW_INCIDENTS) break;
    if (
      await raiseIncident(b, 'unserved', 'Appointment time passed without provider confirmation or arrival.')
    ) {
      created++;
    }
  }

  await flushOpsDigest();
}

export { OPS_EMAIL };

/** Notify waitlisters when a matching slot opens (cancellation/reschedule). */
export async function notifyWaitlistForSlot(slot: {
  id: string;
  providerId: string;
  serviceId: string | null;
  date: string;
  startTime: string;
}): Promise<void> {
  const entries = await prisma.slotWaitlist.findMany({
    where: {
      providerId: slot.providerId,
      notifiedAt: null,
      dateFrom: { lte: slot.date },
      dateTo: { gte: slot.date },
      OR: [{ serviceId: null }, { serviceId: slot.serviceId ?? '__none__' }],
    },
    take: 20,
  });
  for (const w of entries) {
    await prisma.slotWaitlist.update({ where: { id: w.id }, data: { notifiedAt: new Date() } });
    void notifyUser({
      userId: w.customerId,
      email: w.email,
      type: 'waitlist_slot_open',
      title: 'A slot opened up at your requested business',
      body: `An appointment slot is now available on ${slot.date} at ${slot.startTime}. Book it before it's gone.`,
      data: {
        providerId: slot.providerId,
        path: `/providers/${slot.providerId}/book?slot=${slot.id}`,
        ctaLabel: 'Book this slot',
      },
    });
  }
}