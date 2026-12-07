/**
 * Support & Trust/Safety Routes (/api/support)
 * --------------------------------------------
 * Persists public contact & business onboarding applications, plus
 * business-submitted bad-user reports.
 */

import { Router } from 'express';
import prisma from '../prisma.js';
import { logger } from '../logger.js';
import { optionalAuth } from '../middleware/auth.js';
import { validate, supportTicketSchema } from '../validation.js';
import { logAudit, getClientIp } from '../audit.js';
import { canManageProvider } from '../tenantPolicy.js';
import { broadcastEvent } from '../sse.js';
import { notifyUser } from '../notifications.js';
import config from '../config.js';
import { accessDenied, internalError } from '../errorResponse.js';

const router = Router();

router.post('/tickets', optionalAuth, validate(supportTicketSchema), async (req, res) => {
  try {
    const authUser = req.authUser;
    const { type, name, email, message, provider_id, target_user_id, booking_id } = req.body;

    const normalizedType = type === 'business' ? 'business_application' : type;

    if (normalizedType === 'report_user') {
      if (!authUser) {
        return accessDenied(res, 'Only signed-in business managers can report a user.');
      }
      if (provider_id && !(await canManageProvider(authUser, provider_id))) {
        return accessDenied(res, 'You do not have permission to report users for this business.');
      }
    }

    let resolvedTargetUserId = target_user_id || null;
    if (!resolvedTargetUserId && booking_id) {
      const booking = await prisma.booking.findUnique({
        where: { id: booking_id },
        select: { customerId: true, customerEmail: true },
      });
      if (booking?.customerId) {
        resolvedTargetUserId = booking.customerId;
      } else if (booking?.customerEmail) {
        const u = await prisma.user.findUnique({
          where: { email: booking.customerEmail.toLowerCase() },
          select: { id: true },
        });
        resolvedTargetUserId = u?.id ?? null;
      }
    }

    const ticket = await prisma.supportTicket.create({
      data: {
        type: normalizedType,
        name: String(name || authUser?.fullName || '').trim(),
        email: String(email || authUser?.email || '').toLowerCase().trim(),
        message: String(message).trim(),
        providerId: provider_id || authUser?.providerId || null,
        targetUserId: resolvedTargetUserId,
        bookingId: booking_id || null,
        createdById: authUser?.id || null,
      },
    });

    logAudit({
      entity: 'SupportTicket',
      entityId: ticket.id,
      action: `ticket_${normalizedType}`,
      actorId: authUser?.id || 'anonymous',
      actorEmail: ticket.email,
      actorRole: authUser?.role || 'customer',
      ipAddress: getClientIp(req),
      providerId: ticket.providerId,
      justification: `[${normalizedType}] ${ticket.message.slice(0, 200)}`,
    });

    broadcastEvent('ticket:created', {
      ticket: {
        id: ticket.id,
        type: ticket.type,
        name: ticket.name,
        email: ticket.email,
        message: ticket.message,
        provider_id: ticket.providerId,
        target_user_id: ticket.targetUserId,
        booking_id: ticket.bookingId,
        status: ticket.status,
        created_date: ticket.createdAt.toISOString(),
      },
    });

    void notifyUser({
      email: config.supportInboxEmail,
      type: `ticket_${normalizedType}`,
      title: `[BookIt! ${normalizedType}] from ${ticket.email}`,
      body: ticket.message,
      data: { ticketId: ticket.id, type: normalizedType },
      sendPush: false,
    });

    return res.status(201).json({
      success: true,
      ticketId: ticket.id,
      message:
        normalizedType === 'business_application'
          ? 'Thank you! Your business onboarding enquiry has been logged — our team will review and contact you within 1 business day.'
          : normalizedType === 'report_user'
            ? 'User report logged for our Trust & Safety team. We will review and block or remove the account if warranted.'
            : 'Support request logged. Our team will respond within 1 business day.',
    });
  } catch (err) {
    logger.error({ err }, '[support] Create ticket error:');
    return internalError(res, 'submitting support request');
  }
});

export default router;
