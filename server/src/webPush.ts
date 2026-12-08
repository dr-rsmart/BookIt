/**
 * Browser Web Push (VAPID) delivery — TimeTrack parity.
 * ------------------------------------------------------
 * Delivers the same notifications as Expo push to users of the WEB version,
 * even when the BookIt! tab is closed (service worker `push` in public/push-sw.js).
 *
 * Configuration (server env):
 *   VAPID_PUBLIC_KEY   — base64url public key (also served to the browser)
 *   VAPID_PRIVATE_KEY  — base64url private key (secret)
 *   VAPID_SUBJECT      — mailto: or https: contact
 * Generate a pair with:  npx web-push generate-vapid-keys
 *
 * When unconfigured the module is a silent no-op: booking flows never depend
 * on push delivery.
 */

import webpush from 'web-push';
import prisma from './prisma.js';
import { logger } from './logger.js';

let configured: boolean | null = null;

export function getVapidPublicKey(): string | null {
  return process.env.VAPID_PUBLIC_KEY?.trim() || null;
}

function ensureConfigured(): boolean {
  if (configured !== null) return configured;
  const publicKey = getVapidPublicKey();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim() || 'mailto:support@bookit.co.za';
  if (!publicKey || !privateKey) {
    configured = false;
    return false;
  }
  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    configured = true;
  } catch (err) {
    logger.warn({ err }, '[web-push] Invalid VAPID configuration — web push disabled');
    configured = false;
  }
  return configured;
}

export function isWebPushConfigured(): boolean {
  return ensureConfigured();
}

export interface WebPushTarget {
  userId?: string | null;
  email?: string | null;
  providerId?: string | null;
  roles?: string[];
}

/** Best-effort fan-out to every active browser subscription matching the target. */
export async function deliverWebPush(
  target: WebPushTarget,
  title: string,
  body: string,
  data: Record<string, unknown> = {},
): Promise<boolean> {
  if (!ensureConfigured()) return false;
  if (!target.userId && !target.email && !target.providerId) return false;
  const subs = await prisma.webPushSubscription.findMany({
    where: {
      isActive: true,
      ...(target.userId ? { userId: target.userId } : {}),
      ...(target.email ? { email: { equals: target.email, mode: 'insensitive' } } : {}),
      ...(target.providerId ? { providerId: target.providerId } : {}),
      ...(target.roles ? { user: { role: { in: target.roles as never } } } : {}),
    },
    select: { id: true, endpoint: true, p256dh: true, auth: true },
  });
  if (subs.length === 0) return false;

  const payload = JSON.stringify({ title, body, data });
  const gone: string[] = [];
  let anyOk = false;
  for (const sub of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload,
        { TTL: 60 * 60 },
      );
      anyOk = true;
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode;
      // 404/410 = subscription expired or revoked by the browser.
      if (status === 404 || status === 410) gone.push(sub.id);
      else logger.warn({ status: status ?? err }, '[web-push] Delivery failed');
    }
  }
  if (gone.length > 0) {
    await prisma.webPushSubscription.updateMany({
      where: { id: { in: gone } },
      data: { isActive: false },
    });
  }
  return anyOk;
}