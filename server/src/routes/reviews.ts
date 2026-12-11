import { Router } from 'express';
import prisma from '../prisma.js';
import { logger } from '../logger.js';
import { requireAuth, optionalAuth } from '../middleware/auth.js';
import { isMasterAuthorized } from '../masterAuth.js';
import { canManageProvider, isBusinessStaff } from '../tenantPolicy.js';
import {
  validate,
  reviewCreateSchema,
  reviewReplySchema,
  reviewStatusSchema,
} from '../validation.js';
import { logAudit, getClientIp } from '../audit.js';
import { broadcastEvent } from '../sse.js';
import { notifyUser } from '../notifications.js';
import {
  badRequest,
  notFound,
  accessDenied,
  duplicateRecord,
  internalError,
} from '../errorResponse.js';

const router = Router();

function serializeReview(r: any) {
  return {
    id: r.id,
    provider_id: r.providerId,
    booking_id: r.bookingId,
    customer_id: r.customerId,
    customer_name: r.customerName,
    rating: r.rating,
    comment: r.comment || '',
    reply: r.reply || '',
    replied_at: r.repliedAt ? r.repliedAt.toISOString() : null,
    status: r.status,
    created_date: r.createdAt.toISOString(),
    updated_date: r.updatedAt.toISOString(),
  };
}

router.get('/', optionalAuth, async (req, res) => {
  try {
    const providerId = String(req.query.provider_id || req.query.providerId || '').trim();
    if (!providerId) return badRequest(res, 'provider_id is required.');
    if (isBusinessStaff(req.authUser) && providerId !== req.authUser!.providerId) {
      return accessDenied(res, 'Business accounts cannot view reviews of other businesses.');
    }
    const includeHidden =
      req.authUser &&
      (isMasterAuthorized(req.authUser, req.path) ||
        (await canManageProvider(req.authUser, providerId)));
    const items = await prisma.review.findMany({
      where: { providerId, ...(includeHidden ? {} : { status: 'published' }) },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const published = items.filter((r) => r.status === 'published');
    const count = published.length;
    const average =
      count > 0 ? Math.round((published.reduce((s, r) => s + r.rating, 0) / count) * 10) / 10 : 0;
    return res.json({ items: items.map(serializeReview), count, average });
  } catch (err) {
    logger.error({ err }, '[reviews] List error:');
    return internalError(res, 'listing reviews');
  }
});

router.get('/mine', requireAuth, async (req, res) => {
  try {
    const items = await prisma.review.findMany({
      where: { customerId: req.authUser!.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return res.json({ items: items.map(serializeReview) });
  } catch (err) {
    logger.error({ err }, '[reviews] Mine error:');
    return internalError(res, 'loading your reviews');
  }
});

router.post('/', requireAuth, validate(reviewCreateSchema), async (req, res) => {
  try {
    const authUser = req.authUser!;
    const { provider_id: providerId, booking_id: bookingId, rating, comment } = req.body;
    const booking = await prisma.booking.findUnique({ where: { id: bookingId } });
    if (!booking || booking.providerId !== providerId) return notFound(res, 'Booking');
    const isOwner =
      booking.customerId === authUser.id ||
      booking.customerEmail.toLowerCase() === authUser.email.toLowerCase();
    if (!isOwner) return accessDenied(res, 'You can only review your own appointments.');
    if (booking.status !== 'completed') {
      return badRequest(res, 'Reviews can only be submitted for completed appointments.');
    }
    const existing = await prisma.review.findUnique({ where: { bookingId } });
    if (existing) return duplicateRecord(res, 'Review', 'booking');

    const created = await prisma.review.create({
      data: {
        providerId,
        bookingId,
        customerId: authUser.id,
        customerName: authUser.fullName || booking.customerName || 'Customer',
        rating: Number(rating),
        comment: String(comment || '').trim(),
      },
    });
    logAudit({
      entity: 'Review',
      entityId: created.id,
      action: 'create',
      actorId: authUser.id,
      actorEmail: authUser.email,
      actorRole: authUser.role,
      ipAddress: getClientIp(req),
      providerId,
    });
    const serialized = serializeReview(created);
    // Pending reviews are private: only the business (and the author) are told.
    broadcastEvent('review:created', { review: serialized }, { providerId, customerId: authUser.id });
    void notifyUser({
      providerId,
      type: 'review_created',
      title: `New ${created.rating}★ review from ${created.customerName} — awaiting approval`,
      body: created.comment || `${created.rating}/5 stars for ${booking.serviceName}.`,
      data: { reviewId: created.id, providerId, rating: created.rating },
    });
    return res.status(201).json(serialized);
  } catch (err) {
    logger.error({ err }, '[reviews] Create error:');
    return internalError(res, 'submitting review');
  }
});

router.patch('/:id/reply', requireAuth, validate(reviewReplySchema), async (req, res) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.review.findUnique({ where: { id } });
    if (!existing) return notFound(res, 'Review');
    if (!(await canManageProvider(req.authUser!, existing.providerId))) {
      return accessDenied(res, 'You do not have permission to reply to reviews for this business.');
    }
    const replyText = String(req.body.reply || '').trim();
    const updated = await prisma.review.update({
      where: { id },
      data: { reply: replyText, repliedAt: replyText ? new Date() : null },
    });
    const serialized = serializeReview(updated);
    broadcastEvent(
      'review:updated',
      { review: serialized },
      updated.status === 'published'
        ? { providerId: updated.providerId, public: true }
        : { providerId: updated.providerId, customerId: updated.customerId },
    );
    return res.json(serialized);
  } catch (err) {
    logger.error({ err }, '[reviews] Reply error:');
    return internalError(res, 'replying to review');
  }
});

router.patch('/:id/status', requireAuth, validate(reviewStatusSchema), async (req, res) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.review.findUnique({ where: { id } });
    if (!existing) return notFound(res, 'Review');
    // Each business approves or declines its own reviews; Master keeps override.
    const manages = await canManageProvider(req.authUser!, existing.providerId);
    if (!manages && !isMasterAuthorized(req.authUser, req.path)) {
      return accessDenied(res, 'Only the business or Platform Master can moderate this review.');
    }
    const updated = await prisma.review.update({
      where: { id },
      data: { status: req.body.status },
    });
    logAudit({
      entity: 'Review',
      entityId: updated.id,
      action: 'status_' + req.body.status,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      ipAddress: getClientIp(req),
      providerId: updated.providerId,
    });
    const serialized = serializeReview(updated);
    // Public listeners only learn about approvals (or removals of a published review);
    // the review body is only included once it is public.
    const wasOrIsPublic = updated.status === 'published' || existing.status === 'published';
    broadcastEvent(
      'review:updated',
      updated.status === 'published' ? { review: serialized } : { reviewId: updated.id, status: updated.status },
      wasOrIsPublic
        ? { providerId: updated.providerId, public: true }
        : { providerId: updated.providerId, customerId: updated.customerId },
    );
    return res.json(serialized);
  } catch (err) {
    logger.error({ err }, '[reviews] Status error:');
    return internalError(res, 'updating review status');
  }
});

export default router;
