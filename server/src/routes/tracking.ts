/**
 * Public email open/click tracking (>90% plan, WS2 delivery certainty).
 * Records engagement on notifications; click redirects only to internal paths.
 */

import { Router } from 'express';
import prisma from '../prisma.js';
import { verifyTrackingToken } from '../signedLinks.js';
import config from '../config.js';

const router = Router();
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

router.get('/open/:token', async (req, res) => {
  const id = verifyTrackingToken(req.params.token);
  if (id) {
    await prisma.notification
      .updateMany({ where: { id, openedAt: null }, data: { openedAt: new Date() } })
      .catch(() => undefined);
  }
  res.setHeader('Content-Type', 'image/gif');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.end(GIF);
});

router.get('/click/:token', async (req, res) => {
  const id = verifyTrackingToken(req.params.token);
  const to = typeof req.query.to === 'string' ? req.query.to : '/';
  if (id) {
    const now = new Date();
    await prisma.notification
      .updateMany({ where: { id, clickedAt: null }, data: { clickedAt: now, openedAt: now } })
      .catch(() => undefined);
  }
  const safe = to.startsWith('/') && !to.startsWith('//') ? to : '/';
  res.redirect(302, `${config.publicWebUrl}${safe}`);
});

export default router;