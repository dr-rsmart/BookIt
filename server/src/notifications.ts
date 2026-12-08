/**
 * Notification Delivery Service
 * -----------------------------
 * Persists in-app notifications, broadcasts over SSE, and best-effort delivers
 * email (Resend HTTP API via RESEND_API_KEY) and Expo push notifications.
 */

import type { Prisma } from '@prisma/client';
import prisma from './prisma.js';
import { logger } from './logger.js';
import { broadcastEvent } from './sse.js';
import config from './config.js';
import { deliverWebPush } from './webPush.js';
import { deliverEmail, buildNotificationHtml, buildBookingEmailHtml } from './emailService.js';
import { signTrackingToken } from './signedLinks.js';
import { recordPushSent, recordPushFailed, recordPushTokensDeactivated } from './metrics.js';

const OPS_ALERT_EMAIL = process.env.OPS_ALERT_EMAIL || 'admin@smartpatel.tech';

// Spam-safety: batch ops/dead-letter alerts into ONE digest per tick instead of
// one email per event (many messages to a single inbox look like backscatter).
const opsDigest: string[] = [];
export function queueOpsAlert(line: string): void {
  opsDigest.push(line);
}
export async function flushOpsDigest(): Promise<void> {
  if (opsDigest.length === 0) return;
  const lines = opsDigest.splice(0, opsDigest.length);
  await sendEmail(
    OPS_ALERT_EMAIL,
    `[BookIt] ops digest: ${lines.length} event(s)`,
    lines.join('\n'),
  ).catch(() => undefined);
}

export interface NotifyInput {
  userId?: string | null;
  providerId?: string | null;
  email?: string | null;
  type: string;
  title: string;
  body?: string;
  data?: Record<string, unknown>;
  sendEmail?: boolean;
  sendPush?: boolean;
  redundant?: boolean;
}

interface Recipient {
  userId: string | null;
  email: string | null;
}

async function resolveRecipients(input: NotifyInput): Promise<Recipient[]> {
  if (input.userId) {
    const user = await prisma.user.findUnique({
      where: { id: input.userId },
      select: { id: true, email: true, isBlocked: true },
    });
    if (user && !user.isBlocked) return [{ userId: user.id, email: user.email }];
    return input.email ? [{ userId: null, email: input.email }] : [];
  }
  if (input.providerId) {
    const staff = await prisma.user.findMany({
      where: { providerId: input.providerId, isBlocked: false },
      select: { id: true, email: true },
      take: 10,
    });
    const provider = await prisma.provider.findUnique({
      where: { id: input.providerId },
      select: { email: true, ownerEmail: true },
    });
    const recipients: Recipient[] = staff.map((s) => ({ userId: s.id, email: s.email }));
    const businessEmail = provider?.email || provider?.ownerEmail || null;
    if (
      businessEmail &&
      !recipients.some((r) => r.email?.toLowerCase() === businessEmail.toLowerCase())
    ) {
      recipients.push({ userId: null, email: businessEmail });
    }
    return recipients;
  }
  return input.email ? [{ userId: null, email: input.email }] : [];
}

export async function sendEmail(
  to: string,
  subject: string,
  text: string,
  replyTo?: string,
  html?: string,
): Promise<boolean> {
  // ctp-now parity ladder: Resend first, raw-socket SMTP fallback second.
  const result = await deliverEmail({ to, subject, text, html, replyTo });
  return result.delivered;
}

async function sendExpoPush(
  userId: string,
  title: string,
  body: string,
  data: Record<string, unknown>,
): Promise<boolean> {
  try {
    const tokens = await prisma.pushToken.findMany({
      where: { userId, isActive: true },
      select: { id: true, token: true },
    });
    if (tokens.length === 0) return false;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.expoPushAccessToken) {
      headers.Authorization = `Bearer ${config.expoPushAccessToken}`;
    }

    let anyOk = false;
    const invalidIds: string[] = [];
    // Expo's hard ceiling is 100 messages per request. Chunk at 90 and send
    // chunks SEQUENTIALLY to respect rate limits (TimeTrack parity).
    const CHUNK_SIZE = 90;
    for (let start = 0; start < tokens.length; start += CHUNK_SIZE) {
      const chunk = tokens.slice(start, start + CHUNK_SIZE);
      try {
        const res = await fetch('https://exp.host/--/api/v2/push/send', {
          method: 'POST',
          headers,
          signal: AbortSignal.timeout(15_000),
          body: JSON.stringify(
            chunk.map((t) => ({ to: t.token, sound: 'default', title, body, data })),
          ),
        });
        if (!res.ok) throw new Error(`Expo returned HTTP ${res.status}`);
        const payload = (await res.json().catch(() => null)) as {
          data?: Array<{ status?: string; details?: { error?: string } }>;
          errors?: Array<{ code?: string; message?: string }>;
        } | null;
        if (payload?.errors?.length) {
          recordPushFailed();
          logger.warn(
            { errors: payload.errors.map((e) => e.code ?? e.message ?? 'unknown') },
            '[notify] Expo batch error',
          );
          continue;
        }
        recordPushSent(chunk.length);
        const receipts = payload?.data ?? [];
        for (let i = 0; i < chunk.length && i < receipts.length; i += 1) {
          if (receipts[i]?.status === 'ok') anyOk = true;
          if (receipts[i]?.details?.error === 'DeviceNotRegistered') {
            invalidIds.push(chunk[i].id);
          }
        }
      } catch (err) {
        recordPushFailed();
        logger.warn({ err }, '[notify] Expo push delivery failed');
      }
    }
    if (invalidIds.length > 0) {
      await prisma.pushToken.updateMany({
        where: { id: { in: invalidIds } },
        data: { isActive: false },
      });
      recordPushTokensDeactivated(invalidIds.length);
    }
    return anyOk;
  } catch (err) {
    logger.warn({ err }, '[notify] Expo push failed');
    return false;
  }
}

export interface NotificationTxInput {
  userId?: string | null;
  providerId?: string | null;
  email?: string | null;
  type: string;
  title: string;
  body?: string;
  data?: Record<string, unknown>;
  sendEmail?: boolean;
  sendPush?: boolean;
  redundant?: boolean;
}

/**
 * P4′ crash-safe enqueue: creates the in-app notification row AND its outbox
 * delivery job inside the CALLER's transaction — booking + notification commit
 * together, so a crash can never lose the confirmation.
 */
export async function enqueueNotificationTx(
  tx: Prisma.TransactionClient,
  input: NotificationTxInput,
) {
  const body = input.body || '';
  const data = input.data || {};
  const bookingId = typeof data.bookingId === 'string' ? data.bookingId : null;
  const created = await tx.notification.create({
    data: {
      userId: input.userId ?? null,
      providerId: input.providerId ?? null,
      email: input.email ?? null,
      type: input.type,
      title: input.title,
      body,
      data: data as object,
    },
  });
  await tx.notificationOutbox.create({
    data: {
      notificationId: created.id,
      bookingId,
      userId: input.userId ?? null,
      providerId: input.providerId ?? null,
      email: input.email ?? null,
      type: input.type,
      title: input.title,
      body,
      data: data as object,
      skipPush: input.sendPush === false,
      skipEmail: input.sendEmail === false,
      redundant: input.redundant === true,
    },
  });
  return created;
}

/** Post-commit SSE fan-out for a row created via enqueueNotificationTx. */
export function broadcastNotificationRow(
  row: {
    id: string;
    userId: string | null;
    providerId: string | null;
    type: string;
    title: string;
    body: string;
    createdAt: Date;
  },
  data: Record<string, unknown>,
): void {
  broadcastEvent(
    'notification:created',
    {
      notification: {
        id: row.id,
        user_id: row.userId,
        provider_id: row.providerId,
        type: row.type,
        title: row.title,
        body: row.body,
        data,
        read_at: null,
        created_date: row.createdAt.toISOString(),
      },
    },
    { customerId: row.userId, providerId: row.userId ? null : row.providerId },
  );
}

export async function notifyUser(input: NotifyInput): Promise<void> {
  try {
    const recipients = await resolveRecipients(input);
    const data = input.data || {};
    for (const r of recipients) {
      const row = await prisma.$transaction((tx) =>
        enqueueNotificationTx(tx, { ...input, userId: r.userId, email: r.email }),
      );
      broadcastNotificationRow(row, data);
    }
  } catch (err) {
    logger.warn({ err }, '[notify] Notification pipeline warning');
  }
}

// ── P4′ Outbox worker: capability-first push→email ladder with backoff ──

export const OUTBOX_MAX_ATTEMPTS = 4;
export const OUTBOX_BACKOFF_MS = [120_000, 600_000, 1_800_000];

async function deliverOutboxJob(job: {
  userId: string | null;
  email: string | null;
  title: string;
  body: string;
  data: unknown;
  skipPush: boolean;
  skipEmail: boolean;
  redundant: boolean;
  notificationId: string | null;
  bookingId: string | null;
}): Promise<string | null> {
  const data = (job.data && typeof job.data === 'object' ? job.data : {}) as Record<
    string,
    unknown
  >;
  let pushOk = false;
  if (!job.skipPush) {
    if (job.userId) {
      // Capability check first: no active tokens/subscriptions → skip push entirely.
      const [expoCapable, webCapable] = await Promise.all([
        prisma.pushToken.findFirst({
          where: { userId: job.userId, isActive: true },
          select: { id: true },
        }),
        prisma.webPushSubscription.findFirst({
          where: { userId: job.userId, isActive: true },
          select: { id: true },
        }),
      ]);
      if (expoCapable) {
        pushOk = (await sendExpoPush(job.userId, job.title, job.body, data)) || pushOk;
      }
      if (webCapable) {
        pushOk = (await deliverWebPush({ userId: job.userId }, job.title, job.body, data)) || pushOk;
      }
    } else if (job.email) {
      const webCapable = await prisma.webPushSubscription.findFirst({
        where: { email: job.email, isActive: true },
        select: { id: true },
      });
      if (webCapable) {
        pushOk = await deliverWebPush({ email: job.email }, job.title, job.body, data);
      }
    }
  }
  if (pushOk && !job.redundant) return 'push';
  let emailOk = false;
  if (!job.skipEmail && job.email) {
    const path = typeof data.path === 'string' ? data.path : null;
    const trackToken = job.notificationId ? signTrackingToken(job.notificationId) : null;
    const ctaUrl = path
      ? trackToken
        ? `${config.publicWebUrl}/api/track/click/${trackToken}?to=${encodeURIComponent(path)}`
        : `${config.publicWebUrl}${path}`
      : undefined;
    const rows = Array.isArray(data.rows) ? (data.rows as Array<[string, string]>) : null;
    const html = rows
      ? buildBookingEmailHtml({
          title: job.title,
          intro: typeof data.intro === 'string' ? data.intro : undefined,
          rows,
          ctaUrl,
          ctaLabel: typeof data.ctaLabel === 'string' ? data.ctaLabel : undefined,
          trackToken: trackToken || undefined,
        })
      : buildNotificationHtml(job.title, job.body, ctaUrl, trackToken || undefined);
    emailOk = await sendEmail(job.email, job.title, job.body, undefined, html);
  }
  if (pushOk && emailOk) return 'push+email';
  if (pushOk) return 'push';
  if (emailOk) return 'email';
  return null;
}

/** Claims due outbox jobs and delivers them; backs off failures, dead-letters after max attempts. */
export async function runOutboxTick(): Promise<void> {
  const jobs = await prisma.notificationOutbox.findMany({
    where: { status: 'pending', nextAttemptAt: { lte: new Date() } },
    orderBy: { nextAttemptAt: 'asc' },
    take: 50,
  });
  // Burst guard: cap outbound emails per tick; remaining jobs stay pending and
  // are picked up next tick (cron runs every 60s), keeping us under sender limits.
  const MAX_EMAILS_PER_TICK = 8;
  let emailsThisTick = 0;
  for (const job of jobs) {
    if (emailsThisTick >= MAX_EMAILS_PER_TICK) break;
    let via: string | null = null;
    let failure = 'all channels failed';
    try {
      via = await deliverOutboxJob(job);
    } catch (err) {
      failure = err instanceof Error ? err.message.slice(0, 300) : 'delivery error';
      logger.warn({ err, jobId: job.id }, '[outbox] Delivery attempt errored');
    }
    const attempts = job.attempts + 1;
    if (via) {
      if (via.includes('email')) emailsThisTick++;
      await prisma.notificationOutbox.update({
        where: { id: job.id },
        data: { status: 'delivered', deliveredVia: via, attempts, lastError: null },
      });
      if (job.notificationId) {
        const now = new Date();
        await prisma.notification
          .update({
            where: { id: job.notificationId },
            data: {
              deliveredAt: now,
              ...(via.includes('push') ? { pushSentAt: now } : {}),
              ...(via.includes('email') ? { emailSentAt: now } : {}),
            },
          })
          .catch(() => undefined);
      }
    } else if (attempts >= OUTBOX_MAX_ATTEMPTS) {
      await prisma.notificationOutbox.update({
        where: { id: job.id },
        data: { status: 'dead', attempts, lastError: failure, alertedAt: new Date() },
      });
      logger.warn({ jobId: job.id, type: job.type }, '[outbox] Job dead-lettered after max attempts');
      queueOpsAlert(
        `Dead-letter ${job.type} to ${job.email || job.userId || 'unknown'} (booking ${job.bookingId || 'n/a'}) after ${attempts} attempts: ${failure}`,
      );
    } else {
      await prisma.notificationOutbox.update({
        where: { id: job.id },
        data: {
          attempts,
          nextAttemptAt: new Date(Date.now() + OUTBOX_BACKOFF_MS[attempts - 1]),
          lastError: failure,
        },
      });
    }
  }
  await flushOpsDigest();
}
