/**
 * Notification Delivery Service
 * -----------------------------
 * Persists in-app notifications, broadcasts over SSE, and best-effort delivers
 * email (Resend HTTP API via RESEND_API_KEY) and Expo push notifications.
 */

import prisma from './prisma.js';
import { logger } from './logger.js';
import { broadcastEvent } from './sse.js';
import config from './config.js';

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

async function sendEmail(to: string, subject: string, text: string): Promise<boolean> {
  if (!config.resendApiKey) return false;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: config.notifyEmailFrom, to: [to], subject, text }),
    });
    if (!res.ok) {
      logger.warn({ status: res.status }, '[notify] Email delivery rejected');
      return false;
    }
    return true;
  } catch (err) {
    logger.warn({ err }, '[notify] Email delivery failed');
    return false;
  }
}

async function sendExpoPush(
  userId: string,
  title: string,
  body: string,
  data: Record<string, unknown>,
): Promise<boolean> {
  try {
    const tokens = await prisma.pushToken.findMany({
      where: { userId },
      select: { token: true },
    });
    if (tokens.length === 0) return false;
    const messages = tokens.map((t) => ({ to: t.token, sound: 'default', title, body, data }));
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.expoPushAccessToken) {
      headers.Authorization = `Bearer ${config.expoPushAccessToken}`;
    }
    const res = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers,
      body: JSON.stringify(messages),
    });
    if (!res.ok) return false;
    const payload = (await res.json().catch(() => null)) as {
      data?: Array<{ status: string; details?: { error?: string } }>;
    } | null;
    const results = payload?.data || [];
    const invalid = results
      .map((r, i) =>
        r.status === 'error' && r.details?.error === 'DeviceNotRegistered' ? tokens[i].token : null,
      )
      .filter(Boolean) as string[];
    if (invalid.length > 0) {
      await prisma.pushToken.deleteMany({ where: { token: { in: invalid } } });
    }
    return results.some((r) => r.status === 'ok');
  } catch (err) {
    logger.warn({ err }, '[notify] Expo push failed');
    return false;
  }
}

export async function notifyUser(input: NotifyInput): Promise<void> {
  try {
    const recipients = await resolveRecipients(input);
    const body = input.body || '';
    const data = input.data || {};
    for (const r of recipients) {
      const row = await prisma.notification.create({
        data: {
          userId: r.userId,
          providerId: input.providerId ?? null,
          email: r.email,
          type: input.type,
          title: input.title,
          body,
          data: data as object,
        },
      });
      broadcastEvent(
        'notification:created',
        {
          notification: {
            id: row.id,
            user_id: r.userId,
            provider_id: row.providerId,
            type: row.type,
            title: row.title,
            body: row.body,
            data,
            read_at: null,
            created_date: row.createdAt.toISOString(),
          },
        },
        { customerId: r.userId, providerId: r.userId ? null : input.providerId },
      );
      const emailOk =
        input.sendEmail !== false && r.email ? await sendEmail(r.email, input.title, body) : false;
      const pushOk =
        input.sendPush !== false && r.userId
          ? await sendExpoPush(r.userId, input.title, body, data)
          : false;
      if (emailOk || pushOk) {
        await prisma.notification.update({
          where: { id: row.id },
          data: {
            emailSentAt: emailOk ? new Date() : null,
            pushSentAt: pushOk ? new Date() : null,
          },
        });
      }
    }
  } catch (err) {
    logger.warn({ err }, '[notify] Notification pipeline warning');
  }
}
