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
import { validate, notificationReadSchema, pushTokenSchema } from '../validation.js';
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
      update: { userId, platform },
      create: { userId, token, platform },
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

export default router;
