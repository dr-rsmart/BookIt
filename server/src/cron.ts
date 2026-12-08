/**
 * Background Cron Runner
 * ----------------------
 * Uses distributed DB lock (`CronLock`) to:
 * 1. Auto-stamp 24-hour upcoming appointment reminders
 * 2. Auto-complete past confirmed bookings whose end time has passed
 */

import prisma from './prisma.js';
import { logger } from './logger.js';
import { businessNow, businessDateStr, businessTimeToEpoch } from './timezone.js';
import { isSlotExpiredByCutoff } from './overlap.js';
import { broadcastEvent } from './sse.js';
import { notifyUser, runOutboxTick } from './notifications.js';
import { bookingManagePath } from './signedLinks.js';
import { buildBookingEmailContext } from './bookingEmail.js';
import { runRecoveryTick } from './recovery.js';

let cronTimer: NodeJS.Timeout | null = null;
const INSTANCE_ID = `bt-node-${process.pid}-${Math.random().toString(36).slice(2, 7)}`;

async function acquireLock(jobName: string, ttlMs: number): Promise<boolean> {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs);
  try {
    await prisma.cronLock.deleteMany({
      where: { jobName, expiresAt: { lt: now } },
    });
    await prisma.cronLock.create({
      data: { jobName, lockedBy: INSTANCE_ID, lockedAt: now, expiresAt },
    });
    return true;
  } catch {
    return false;
  }
}

async function releaseLock(jobName: string): Promise<void> {
  try {
    await prisma.cronLock.deleteMany({
      where: { jobName, lockedBy: INSTANCE_ID },
    });
  } catch {
    // ignore
  }
}

export async function runBookingMaintenanceTick(): Promise<void> {
  const locked = await acquireLock('booking_maintenance', 55_000);
  if (!locked) return;

  try {
    const { dateStr, timeStr } = businessNow();
    const nowMs = Date.now();

    // Auto-stamp and deliver reminders according to each business's configured lead time
    // (default 1440 min = 24h; supports 1h up to 7 days).
    const maxHorizonDate = businessDateStr(new Date(nowMs + 8 * 24 * 60 * 60 * 1000));

    const candidateReminders = await prisma.booking.findMany({
      where: {
        date: { gte: dateStr, lte: maxHorizonDate },
        status: { in: ['confirmed', 'pending'] },
        reminderSentAt: null,
      },
      include: {
        provider: {
          select: { reminderMinutesBefore: true },
        },
      },
      take: 100,
    });

    for (const b of candidateReminders) {
      const leadMinutes = Math.max(5, b.provider?.reminderMinutesBefore ?? 1440);
      const startEpoch = businessTimeToEpoch(b.date, b.startTime);
      if (Number.isNaN(startEpoch)) continue;
      const msUntilStart = startEpoch - nowMs;
      if (msUntilStart <= 0 || msUntilStart > leadMinutes * 60_000) continue;

      await prisma.booking.update({
        where: { id: b.id },
        data: { reminderSentAt: new Date() },
      });
      broadcastEvent(
        'booking:reminder',
        { bookingId: b.id, providerId: b.providerId },
        { providerId: b.providerId, customerId: b.customerId },
      );
      const remindCtx = buildBookingEmailContext(b, 'customer', 'reminder', {
        managePath: bookingManagePath(b),
      });
      void notifyUser({
        userId: b.customerId,
        email: b.customerEmail,
        providerId: b.providerId,
        type: 'booking_reminder',
        title: `Upcoming appointment at ${b.providerName}`,
        body: remindCtx.body,
        data: {
          bookingId: b.id,
          providerId: b.providerId,
          date: b.date,
          startTime: b.startTime,
          path: remindCtx.path,
          rows: remindCtx.rows,
          intro: remindCtx.intro,
          ctaLabel: remindCtx.ctaLabel,
        },
      });
    }

    // Escalating cadence: a second "starting soon" reminder ~2h before start.
    const soonReminders = await prisma.booking.findMany({
      where: {
        status: { in: ['confirmed', 'pending'] },
        reminderSentAt: { not: null },
        secondReminderSentAt: null,
        date: { gte: dateStr, lte: maxHorizonDate },
      },
      take: 100,
    });
    for (const b of soonReminders) {
      const startEpoch = businessTimeToEpoch(b.date, b.startTime);
      if (Number.isNaN(startEpoch)) continue;
      const msUntil = startEpoch - nowMs;
      if (msUntil <= 0 || msUntil > 120 * 60_000) continue;
      await prisma.booking.update({ where: { id: b.id }, data: { secondReminderSentAt: new Date() } });
      const soonCtx = buildBookingEmailContext(b, 'customer', 'reminder', { managePath: bookingManagePath(b) });
      void notifyUser({
        userId: b.customerId,
        email: b.customerEmail,
        providerId: b.providerId,
        type: 'booking_reminder_soon',
        title: `Starting soon: ${b.serviceName} at ${b.startTime}`,
        body: soonCtx.body,
        data: {
          bookingId: b.id,
          providerId: b.providerId,
          path: soonCtx.path,
          rows: soonCtx.rows,
          intro: 'Your appointment is coming up soon.',
          ctaLabel: soonCtx.ctaLabel,
        },
        redundant: true,
      });
    }

    // Auto-complete past confirmed bookings whose end time has passed
    // (only for businesses with autoCompleteBookings enabled, so manual no-show marking isn't masked)
    const pastDue = await prisma.booking.findMany({
      where: {
        status: 'confirmed',
        // P5a no-show guard: only auto-complete days the provider actually saw
        // (implicit ack from the Today board). Unseen past bookings stay open for
        // explicit completed/no_show marking instead of being silently masked.
        providerAckAt: { not: null },
        provider: {
          autoCompleteBookings: true,
        },
        OR: [
          { date: { lt: dateStr } },
          { date: dateStr, endTime: { lte: timeStr } },
        ],
      },
      take: 50,
    });

    for (const b of pastDue) {
      const completed = await prisma.booking.update({
        where: { id: b.id },
        data: { status: 'completed' },
      });
      broadcastEvent(
        'booking:updated',
        { booking: { ...b, status: 'completed', updatedAt: completed.updatedAt.toISOString() } },
        { providerId: b.providerId, customerId: b.customerId },
      );
    }

    // Auto-expire and remove open slots that have passed their cutoff time
    const candidateOpenSlots = await prisma.slot.findMany({
      where: {
        status: 'open',
        date: { lte: dateStr },
      },
      select: {
        id: true,
        providerId: true,
        date: true,
        startTime: true,
        cutoffMinutes: true,
      },
      take: 200,
    });

    const expiredSlots = candidateOpenSlots.filter((s) =>
      isSlotExpiredByCutoff(s.date, s.startTime, s.cutoffMinutes, dateStr, timeStr),
    );

    if (expiredSlots.length > 0) {
      await prisma.slot.deleteMany({
        where: {
          id: { in: expiredSlots.map((s) => s.id) },
          status: 'open',
        },
      });
      for (const s of expiredSlots) {
        broadcastEvent(
          'slot:deleted',
          { slotId: s.id },
          { providerId: s.providerId, public: true },
        );
      }
    }

    // P5b: escalate today's bookings the provider hasn't acknowledged within 15 minutes.
    const unacked = await prisma.booking.findMany({
      where: {
        date: dateStr,
        status: { in: ['pending', 'confirmed'] },
        providerAckAt: null,
        escalatedAt: null,
        createdAt: { lte: new Date(nowMs - 15 * 60_000) },
      },
      take: 20,
    });
    for (const b of unacked) {
      await prisma.booking.update({ where: { id: b.id }, data: { escalatedAt: new Date() } });
      const unackedCtx = buildBookingEmailContext(b, 'provider', 'unacked');
      void notifyUser({
        providerId: b.providerId,
        type: 'booking_unacked',
        title: `Unseen booking: ${b.customerName} at ${b.startTime}`,
        body: unackedCtx.body,
        data: {
          bookingId: b.id,
          providerId: b.providerId,
          path: unackedCtx.path,
          rows: unackedCtx.rows,
          intro: unackedCtx.intro,
          ctaLabel: unackedCtx.ctaLabel,
        },
      });
    }
  } catch (err) {
    logger.warn({ err }, '[cron] Maintenance tick warning:');
  } finally {
    await releaseLock('booking_maintenance');
  }
}

// P4′: outbox delivery runs under its OWN lock — slow external SMTP/HTTP I/O
// must never starve the time-critical maintenance tick (reminders/escalation).
export async function runOutboxMaintenanceTick(): Promise<void> {
  const locked = await acquireLock('notification_outbox', 120_000);
  if (!locked) return;
  try {
    await runOutboxTick();
  } catch (err) {
    logger.warn({ err }, '[cron] Outbox tick warning:');
  } finally {
    await releaseLock('notification_outbox');
  }
}

export function startCron(): void {
  if (cronTimer) return;
  cronTimer = setInterval(() => {
    void runBookingMaintenanceTick();
    void runOutboxMaintenanceTick();
    void runRecoveryMaintenanceTick();
  }, 60_000);
  cronTimer.unref?.();
  logger.info('[cron] BookIt! maintenance cron started (60s interval).');
}

// >90% plan: failure detection & recovery runs under its own lock.
export async function runRecoveryMaintenanceTick(): Promise<void> {
  const locked = await acquireLock('booking_recovery', 120_000);
  if (!locked) return;
  try {
    await runRecoveryTick();
  } catch (err) {
    logger.warn({ err }, '[cron] Recovery tick warning:');
  } finally {
    await releaseLock('booking_recovery');
  }
}

export function stopCron(): void {
  if (cronTimer) {
    clearInterval(cronTimer);
    cronTimer = null;
  }
}
