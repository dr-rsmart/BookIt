/**
 * In-App Notifications & Push Token Routes (/api/notifications)
 * -------------------------------------------------------------
 * Lists the signed-in user's notifications, marks items read, and registers
 * Expo push tokens for mobile push delivery.
 */

import { Router } from 'express';
import prisma from '../prisma.js';
import { logger } from '../logger.js';
import { requireAuth } from '../middleware/auth.js';
import {
  validate,
  notificationReadSchema,
  pushTokenSchema,
  webPushSubscribeSchema,
  webPushUnsubscribeSchema,
} from '../validation.js';
import { getVapidPublicKey } from '../webPush.js';
import { internalError } from '../errorResponse.js';

const router = Router();

router.use(requireAuth);

router.get('/', async (req, res) => {
  try {
    const userId = req.authUser!.id;
    const [items, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 40,
      }),
      prisma.notification.count({
        where: { userId, readAt: null },
      }),
    ]);

    return res.json({
      items: items.map((n) => ({
        id: n.id,
        user_id: n.userId,
        provider_id: n.providerId,
        type: n.type,
        title: n.title,
        body: n.body,
        data: (n.data && typeof n.data === 'object' ? n.data : {}) as Record<string, unknown>,
        read_at: n.readAt ? n.readAt.toISOString() : null,
        created_date: n.createdAt.toISOString(),
      })),
      unreadCount,
    });
  } catch (err) {
    logger.error({ err }, '[notifications] List error:');
    return internalError(res, 'loading notifications');
  }
});

router.post('/read', validate(notificationReadSchema), async (req, res) => {
  try {
    const userId = req.authUser!.id;
    const { ids, all } = req.body;
    const now = new Date();

    if (all || !Array.isArray(ids) || ids.length === 0) {
      await prisma.notification.updateMany({
        where: { userId, readAt: null },
        data: { readAt: now },
      });
    } else {
      await prisma.notification.updateMany({
        where: { userId, id: { in: ids }, readAt: null },
        data: { readAt: now },
      });
    }

    return res.json({ success: true });
  } catch (err) {
    logger.error({ err }, '[notifications] Mark read error:');
    return internalError(res, 'marking notifications as read');
  }
});

router.post('/push-tokens', validate(pushTokenSchema), async (req, res) => {
  try {
    const userId = req.authUser!.id;
    const { token, platform } = req.body;
    await prisma.pushToken.upsert({
      where: { token },
      update: { userId, platform, isActive: true, lastSeenAt: new Date() },
      create: { userId, token, platform, isActive: true },
    });
    return res.status(201).json({ success: true });
  } catch (err) {
    logger.error({ err }, '[notifications] Register push token error:');
    return internalError(res, 'registering push token');
  }
});

router.delete('/push-tokens', async (req, res) => {
  try {
    const userId = req.authUser!.id;
    const token = String(req.body?.token || req.query.token || '').trim();
    if (token) {
      await prisma.pushToken.deleteMany({ where: { userId, token } });
    }
    return res.json({ success: true });
  } catch (err) {
    logger.error({ err }, '[notifications] Delete push token error:');
    return internalError(res, 'removing push token');
  }
});

// ── Browser Web Push (VAPID) — TimeTrack parity ──
// GET the VAPID public key (null → web push not configured on this server).
router.get('/web-push/public-key', (_req, res) => {
  res.json({ publicKey: getVapidPublicKey() });
});

router.post('/web-push', validate(webPushSubscribeSchema), async (req, res) => {
  try {
    const authUser = req.authUser!;
    const { endpoint, keys } = req.body as {
      endpoint: string;
      keys: { p256dh: string; auth: string };
    };
    const userAgent = (req.get('user-agent') ?? '').slice(0, 300) || null;
    const fields = {
      p256dh: keys.p256dh,
      auth: keys.auth,
      userId: authUser.id,
      email: authUser.email,
      providerId: authUser.providerId ?? null,
      userAgent,
      isActive: true,
    };
    await prisma.webPushSubscription.upsert({
      where: { endpoint },
      create: { endpoint, ...fields },
      update: fields,
    });
    return res.json({ success: true });
  } catch (err) {
    logger.error({ err }, '[notifications] Web push subscribe error:');
    return internalError(res, 'registering web push subscription');
  }
});

router.delete('/web-push', validate(webPushUnsubscribeSchema), async (req, res) => {
  try {
    const { endpoint } = req.body as { endpoint: string };
    // Scoped strictly to the caller so a shared browser sign-out only ever
    // removes THIS user's subscription.
    await prisma.webPushSubscription.deleteMany({
      where: { endpoint, userId: req.authUser!.id },
    });
    return res.json({ success: true });
  } catch (err) {
    logger.error({ err }, '[notifications] Web push unsubscribe error:');
    return internalError(res, 'removing web push subscription');
  }
});

export default router;
