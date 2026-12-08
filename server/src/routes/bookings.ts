/**
 * Booking Routes (/api/bookings)
 * ------------------------------
 * Atomic appointment booking, provider KPI stats, status transitions,
 * slot release on cancellation, and customer email reminders.
 */

import { Router, type Request, type Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../prisma.js';
import { logger } from '../logger.js';
import { requireAuth, optionalAuth } from '../middleware/auth.js';
import { serializeBooking } from '../serializers.js';
import { logAudit, getClientIp, computeChanges } from '../audit.js';
import { broadcastEvent } from '../sse.js';
import { businessNow } from '../timezone.js';
import { isSlotExpiredByCutoff } from '../overlap.js';
import { recordBookingCreated, recordBookingCancelled } from '../metrics.js';
import { canManageProvider, canMutateBooking, isBusinessStaff } from '../tenantPolicy.js';
import { parsePagination, setPageHeaders } from '../pagination.js';
import { validate, bulkBookingSchema, bookingCreateSchema, bookingAckSchema } from '../validation.js';
import { normalizeIdempotencyKey, computeCustomerPrice } from '../bookingIntegrity.js';
import { verifyBookingLink, bookingManagePath } from '../signedLinks.js';
import { buildBookingEmailContext, formatDateHuman, formatTime12 } from '../bookingEmail.js';
import { raiseIncident, notifyWaitlistForSlot } from '../recovery.js';
import { notifyUser, enqueueNotificationTx, broadcastNotificationRow } from '../notifications.js';
import { computeProviderReport, csvEscape } from '../report.js';
import {
  badRequest,
  notFound,
  accessDenied,
  conflictError,
  internalError,
  unauthorized,
} from '../errorResponse.js';

const router = Router();

const BOOKING_STATUSES = ['pending', 'confirmed', 'completed', 'cancelled', 'no_show'] as const;

/** Lightweight provider location lookup for customer email cards. */
async function providerAddress(providerId: string): Promise<string> {
  const p = await prisma.provider.findUnique({
    where: { id: providerId },
    select: { street: true, city: true },
  });
  return [p?.street, p?.city].filter(Boolean).join(', ');
}

// ── GET /api/bookings/report & /api/bookings/report/export ──
router.get('/report', requireAuth, async (req, res) => {
  try {
    const authUser = req.authUser!;
    const providerId = String(
      req.query.provider_id || req.query.providerId || authUser.providerId || '',
    );
    if (!providerId) return badRequest(res, 'Provider ID is required.');
    if (!(await canManageProvider(authUser, providerId))) {
      return accessDenied(res, 'You do not have permission to view reports for this business.');
    }

    const { dateStr: today } = businessNow();
    const defaultFrom = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const fromDate = String(req.query.from || defaultFrom).slice(0, 10);
    const toDate = String(req.query.to || today).slice(0, 10);

    const report = await computeProviderReport(providerId, fromDate, toDate);
    const { bookings: _raw, ...payload } = report;
    return res.json(payload);
  } catch (err) {
    logger.error({ err }, '[bookings] Report error:');
    return internalError(res, 'generating booking report');
  }
});

router.get('/report/export', requireAuth, async (req, res) => {
  try {
    const authUser = req.authUser!;
    const providerId = String(
      req.query.provider_id || req.query.providerId || authUser.providerId || '',
    );
    if (!providerId) return badRequest(res, 'Provider ID is required.');
    if (!(await canManageProvider(authUser, providerId))) {
      return accessDenied(res, 'You do not have permission to export reports for this business.');
    }

    const { dateStr: today } = businessNow();
    const defaultFrom = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const fromDate = String(req.query.from || defaultFrom).slice(0, 10);
    const toDate = String(req.query.to || today).slice(0, 10);
    const section = String(req.query.section || 'bookings');

    const report = await computeProviderReport(providerId, fromDate, toDate);
    const lines: string[] = [];

    if (section === 'clients') {
      lines.push(
        'Customer Name,Email,Phone,Total Visits,Completed,No Shows,Cancelled,Total Billable (ZAR),First Visit,Last Visit',
      );
      for (const c of report.clients) {
        lines.push(
          [
            csvEscape(c.name),
            csvEscape(c.email),
            csvEscape(c.phone),
            c.visits,
            c.completed,
            c.no_show,
            c.cancelled,
            c.revenue.toFixed(2),
            c.firstVisit,
            c.lastVisit,
          ].join(','),
        );
      }
    } else {
      lines.push(
        'Date,Start Time,End Time,Customer Name,Customer Email,Customer Phone,Service,Professional,Status,Price (ZAR),Notes',
      );
      for (const b of report.bookings) {
        lines.push(
          [
            b.date,
            b.startTime,
            b.endTime,
            csvEscape(b.customerName),
            csvEscape(b.customerEmail),
            csvEscape(b.customerPhone || ''),
            csvEscape(b.serviceName),
            csvEscape(b.professionalName || ''),
            b.status,
            b.price != null ? Number(b.price).toFixed(2) : '',
            csvEscape(b.notes || ''),
          ].join(','),
        );
      }
    }

    const filename = `bookit-${section}-${fromDate}-to-${toDate}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(lines.join('\r\n'));
  } catch (err) {
    logger.error({ err }, '[bookings] Report export error:');
    return internalError(res, 'exporting booking report');
  }
});

// ── GET /api/bookings/stats ──
// Provider Overview KPIs: todayCount, upcomingCount, pendingCount, revenue, todaySchedule
router.get('/stats', requireAuth, async (req, res) => {
  try {
    const authUser = req.authUser!;
    const providerId = String(req.query.provider_id || req.query.providerId || authUser.providerId || '');
    if (!providerId) {
      return badRequest(res, 'Provider ID is required.');
    }

    if (!(await canManageProvider(authUser, providerId))) {
      return accessDenied(res, 'You do not have permission to view statistics for this business.');
    }

    const { dateStr: today } = businessNow();

    const [todayCount, upcomingCount, pendingCount, completedAgg, todayBookings] =
      await Promise.all([
        prisma.booking.count({
          where: {
            providerId,
            date: today,
            status: { in: ['pending', 'confirmed'] },
          },
        }),
        prisma.booking.count({
          where: {
            providerId,
            date: { gte: today },
            status: { in: ['pending', 'confirmed'] },
          },
        }),
        prisma.booking.count({
          where: {
            providerId,
            status: 'pending',
          },
        }),
        prisma.booking.aggregate({
          where: {
            providerId,
            status: 'completed',
          },
          _sum: {
            price: true,
          },
        }),
        prisma.booking.findMany({
          where: {
            providerId,
            date: today,
            status: { not: 'cancelled' },
          },
          orderBy: { startTime: 'asc' },
          take: 50,
        }),
      ]);

    const revenue = completedAgg._sum.price ? Number(completedAgg._sum.price) : 0;

    return res.json({
      todayCount,
      upcomingCount,
      pendingCount,
      revenue,
      todaySchedule: todayBookings.map(serializeBooking),
    });
  } catch (err) {
    logger.error({ err }, '[bookings] Stats error:');
    return internalError(res, 'loading booking statistics');
  }
});

// ── GET /api/bookings ──
router.get('/', requireAuth, async (req, res) => {
  try {
    const authUser = req.authUser!;
    const providerId = (req.query.provider_id || req.query.providerId) as string | undefined;
    const customerId = (req.query.customer_id || req.query.customerId) as string | undefined;
    const status = req.query.status as string | undefined;
    const tab = req.query.tab as string | undefined;
    const date = req.query.date as string | undefined;
    const dateGte = req.query.date_gte as string | undefined;
    const dateLte = req.query.date_lte as string | undefined;
    const meta = parsePagination(req, { defaultLimit: 100, maxLimit: 500 });

    const { dateStr: today } = businessNow();
    const where: Prisma.BookingWhereInput = {};

    if (providerId) {
      if (!(await canManageProvider(authUser, providerId))) {
        return accessDenied(res, 'You do not have permission to view bookings for this business.');
      }
      where.providerId = providerId;
    } else if (customerId) {
      where.OR = [
        { customerId: authUser.role === 'master' ? customerId : authUser.id },
        { customerEmail: { equals: authUser.email, mode: 'insensitive' } },
      ];
    } else if (authUser.role === 'customer') {
      where.OR = [
        { customerId: authUser.id },
        { customerEmail: { equals: authUser.email, mode: 'insensitive' } },
      ];
    } else if (authUser.providerId) {
      where.providerId = authUser.providerId;
    } else if (authUser.role !== 'master') {
      // Tenant-isolation guard: a business account with no linked provider must
      // NEVER fall through to an unfiltered (all-tenant) booking query.
      return res.json({ items: [], total: 0, limit: meta.limit, offset: meta.offset });
    }

    if (tab === 'upcoming') {
      where.date = { gte: today };
      where.status = { in: ['pending', 'confirmed'] };
    } else if (tab && tab !== 'all') {
      if ((BOOKING_STATUSES as readonly string[]).includes(tab)) {
        where.status = tab as any;
      }
    } else if (status) {
      if ((BOOKING_STATUSES as readonly string[]).includes(status)) {
        where.status = status as any;
      }
    }

    if (date) {
      where.date = date;
    } else if (dateGte || dateLte) {
      where.date = {
        ...(dateGte ? { gte: dateGte } : {}),
        ...(dateLte ? { lte: dateLte } : {}),
      };
    }

    const [bookings, total] = await Promise.all([
      prisma.booking.findMany({
        where,
        orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
        take: meta.limit,
        skip: meta.offset,
      }),
      prisma.booking.count({ where }),
    ]);

    setPageHeaders(res, total, meta);
    return res.json({
      items: bookings.map(serializeBooking),
      total,
      limit: meta.limit,
      offset: meta.offset,
    });
  } catch (err) {
    logger.error({ err }, '[bookings] List error:');
    return internalError(res, 'listing bookings');
  }
});

// ── POST /api/bookings ──
// Atomic reservation: verifies slot is open, creates Booking, marks Slot booked.
router.post('/', requireAuth, validate(bookingCreateSchema), async (req, res) => {
  // P1: hoisted so the catch block can replay on unique-violation races.
  let idempotencyKey: string | null = null;
  try {
    const authUser = req.authUser!;
    const body = req.body || {};

    const providerId = String(body.provider_id || body.providerId || '').trim();
    const slotId = body.slot_id || body.slotId || null;
    let serviceId = body.service_id || body.serviceId || null;
    let professionalId = body.professional_id || body.professionalId || null;
    let date = String(body.date || '').trim();
    let startTime = String(body.start_time || body.startTime || '').trim();
    let endTime = String(body.end_time || body.endTime || '').trim();

    if (!providerId || !date || !startTime || !endTime) {
      return badRequest(res, 'Provider, date, start time, and end time are required.');
    }

    if (isBusinessStaff(authUser) && providerId !== authUser.providerId) {
      return accessDenied(
        res,
        'Business accounts cannot book appointments at other businesses.',
      );
    }

    const provider = await prisma.provider.findUnique({ where: { id: providerId } });
    if (!provider || !provider.isActive) {
      return notFound(res, 'Business');
    }

    const isManager = await canManageProvider(authUser, providerId);

    // P1: intent-time idempotency key — network retries replay the original booking.
    idempotencyKey = normalizeIdempotencyKey(
      req.headers['idempotency-key'] ?? body.idempotency_key,
    );

    // P1: customer bookings must claim a real slot for a real service —
    // closes the slotless/custom-time availability bypass.
    if (!isManager) {
      if (!slotId) return badRequest(res, 'Please select an available time slot.');
      if (!serviceId) return badRequest(res, 'Please select a service.');
    }

    if (idempotencyKey) {
      const prior = await prisma.booking.findUnique({ where: { idempotencyKey } });
      if (prior) {
        const ownsPrior =
          prior.customerId === authUser.id ||
          (await canManageProvider(authUser, prior.providerId));
        if (ownsPrior) return res.status(200).json(serializeBooking(prior));
        return conflictError(res, 'This booking key has already been used.');
      }
    }
    const isManualMeta = Boolean(
      body.is_manual ||
        body.isManual ||
        (body.metadata &&
          typeof body.metadata === 'object' &&
          (body.metadata as Record<string, unknown>).manual_booking),
    );
    const providedCustomerEmail = String(body.customer_email || body.customerEmail || '')
      .toLowerCase()
      .trim();
    const providedCustomerName = String(body.customer_name || body.customerName || '').trim();

    let effectiveCustomerId: string | null = authUser.id;
    let effectiveCustomerEmail = authUser.email.toLowerCase().trim();
    let effectiveCustomerName = String(authUser.fullName || authUser.email).trim();

    if (isManager && (isManualMeta || providedCustomerName || providedCustomerEmail || body.customer_id || body.customerId)) {
      effectiveCustomerName = providedCustomerName || effectiveCustomerName;
      effectiveCustomerEmail = providedCustomerEmail;

      if (body.customer_id || body.customerId) {
        effectiveCustomerId = String(body.customer_id || body.customerId);
      } else if (providedCustomerEmail) {
        const matchedCustomer = await prisma.user.findUnique({
          where: { email: providedCustomerEmail },
          select: { id: true },
        });
        effectiveCustomerId = matchedCustomer?.id ?? null;
      } else {
        effectiveCustomerId = null;
      }
    }

    // P1: managers keep manual pricing; customer prices are computed server-side
    // from the authoritative Service record + re-summed add-ons (client price ignored).
    let price: Prisma.Decimal | null;
    if (isManager) {
      const rawPrice = body.price;
      price =
        rawPrice === null || rawPrice === undefined || rawPrice === ''
          ? null
          : new Prisma.Decimal(Number(rawPrice));
    } else {
      const targetSlotPre = await prisma.slot.findUnique({ where: { id: String(slotId) } });
      if (!targetSlotPre || targetSlotPre.providerId !== providerId) {
        return notFound(res, 'Time slot');
      }
      const authoritativeServiceId = String(targetSlotPre.serviceId || serviceId);
      const service = await prisma.service.findUnique({
        where: { id: authoritativeServiceId },
      });
      if (!service || service.providerId !== providerId || !service.active) {
        return badRequest(res, 'The selected service is not available at this business.');
      }
      serviceId = service.id;
      price = computeCustomerPrice(service.price, body.metadata);
    }

    const { dateStr: nowDateStr, timeStr: nowTimeStr } = businessNow();

    const { booking: created, customerNotification } = await prisma.$transaction(async (tx) => {
      let resolvedSlotId: string | null = slotId ? String(slotId) : null;
      let authoritativeProName: string | null = null;

      if (resolvedSlotId) {
        const targetSlot = await tx.slot.findUnique({ where: { id: resolvedSlotId } });
        if (!targetSlot || targetSlot.providerId !== providerId) {
          throw Object.assign(new Error('Selected time slot no longer exists.'), {
            status: 404,
            code: 'NOT_FOUND',
          });
        }

        // Enforce availability cutoff expiration for customer bookings
        if (
          !isManager &&
          targetSlot.status === 'open' &&
          isSlotExpiredByCutoff(
            targetSlot.date,
            targetSlot.startTime,
            targetSlot.cutoffMinutes ?? provider.slotCutoffMinutes,
            nowDateStr,
            nowTimeStr,
          )
        ) {
          await tx.slot.deleteMany({
            where: { id: resolvedSlotId, status: 'open' },
          });
          throw Object.assign(
            new Error('This availability slot has expired and is no longer bookable.'),
            { status: 409, code: 'CONFLICT' },
          );
        }

        // Atomic check-and-set update: ensures only ONE concurrent transaction claims the slot
        const claimed = await tx.slot.updateMany({
          where: {
            id: resolvedSlotId,
            status: 'open',
          },
          data: {
            status: 'booked',
          },
        });

        if (claimed.count === 0) {
          throw Object.assign(
            new Error('This time slot has just been taken. Please pick another slot.'),
            { status: 409, code: 'CONFLICT' },
          );
        }

        // P1: the claimed slot is authoritative for customer bookings — date,
        // time, professional and service come from the slot, not the client body.
        if (!isManager) {
          date = targetSlot.date;
          startTime = targetSlot.startTime;
          endTime = targetSlot.endTime;
          professionalId = targetSlot.professionalId;
          if (targetSlot.serviceId) serviceId = targetSlot.serviceId;
          const pro = await tx.professional.findUnique({
            where: { id: targetSlot.professionalId },
            select: { name: true },
          });
          authoritativeProName = pro?.name ?? null;
        }
      } else if (professionalId && isManager) {
        // Manual bookings at a custom time that matches an open slot claim it automatically
        const matchingOpenSlot = await tx.slot.findFirst({
          where: {
            providerId,
            professionalId: String(professionalId),
            date,
            startTime,
            status: 'open',
          },
        });
        if (matchingOpenSlot) {
          const claimed = await tx.slot.updateMany({
            where: { id: matchingOpenSlot.id, status: 'open' },
            data: { status: 'booked' },
          });
          if (claimed.count > 0) {
            resolvedSlotId = matchingOpenSlot.id;
          }
        }
      }

      const booking = await tx.booking.create({
        data: {
          providerId,
          providerName: String(body.provider_name || body.providerName || provider.name),
          serviceId: serviceId ? String(serviceId) : null,
          serviceName: String(body.service_name || body.serviceName || 'Appointment'),
          professionalId: professionalId ? String(professionalId) : null,
          professionalName: !isManager
            ? authoritativeProName
            : body.professional_name || body.professionalName
              ? String(body.professional_name || body.professionalName)
              : null,
          slotId: resolvedSlotId,
          idempotencyKey,
          customerId: effectiveCustomerId,
          customerName: effectiveCustomerName,
          customerEmail: effectiveCustomerEmail,
          customerPhone: String(body.customer_phone || body.customerPhone || ''),
          date,
          startTime,
          endTime,
          price,
          notes: String(body.notes || ''),
          metadata:
            body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
              ? (body.metadata as Prisma.InputJsonValue)
              : ({} as Prisma.InputJsonValue),
          status: isManager
            ? body.status && (BOOKING_STATUSES as readonly string[]).includes(body.status)
              ? body.status
              : 'confirmed'
            : provider.requireBookingApproval
              ? 'pending'
              : 'confirmed',
        },
      });

      if (resolvedSlotId) {
        await tx.slot.update({
          where: { id: resolvedSlotId },
          data: {
            bookingId: booking.id,
          },
        });
      }

      // P4′ crash-safe: the customer confirmation commits WITH the booking.
      const customerCtx = buildBookingEmailContext(
        booking,
        'customer',
        booking.status === 'pending' ? 'pending' : 'confirmed',
        {
          managePath: bookingManagePath(booking),
          address: [provider.street, provider.city].filter(Boolean).join(', '),
        },
      );
      const customerNotification =
        effectiveCustomerId || effectiveCustomerEmail
          ? await enqueueNotificationTx(tx, {
              userId: effectiveCustomerId,
              email: effectiveCustomerEmail,
              type: booking.status === 'pending' ? 'booking_pending' : 'booking_confirmed',
              title:
                booking.status === 'pending'
                  ? `Booking request sent to ${booking.providerName}`
                  : `Booking confirmed at ${booking.providerName}`,
              body: customerCtx.body,
              data: {
                bookingId: booking.id,
                providerId: booking.providerId,
                status: booking.status,
                path: customerCtx.path,
                rows: customerCtx.rows,
                intro: customerCtx.intro,
                ctaLabel: customerCtx.ctaLabel,
              },
              redundant: booking.status !== 'pending',
            })
          : null;

      return { booking, customerNotification };
    });

    recordBookingCreated();

    logAudit({
      entity: 'Booking',
      entityId: created.id,
      action: 'create',
      actorId: authUser.id,
      actorEmail: authUser.email,
      actorRole: authUser.role,
      ipAddress: getClientIp(req),
      providerId: created.providerId,
      justification: `Booked "${created.serviceName}" on ${created.date} at ${created.startTime}`,
    });

    const serialized = serializeBooking(created);
    broadcastEvent(
      'booking:created',
      { booking: serialized },
      { providerId: created.providerId, customerId: created.customerId },
    );

    if (created.slotId) {
      broadcastEvent(
        'slot:updated',
        {
          slot: {
            id: created.slotId,
            provider_id: created.providerId,
            status: 'booked',
            booking_id: created.id,
            date: created.date,
            start_time: created.startTime,
            end_time: created.endTime,
          },
        },
        { providerId: created.providerId, public: true },
      );
    }

    if (customerNotification) {
      broadcastNotificationRow(customerNotification, {
        bookingId: created.id,
        providerId: created.providerId,
        status: created.status,
        path: bookingManagePath(created),
      });
    }

    if (!isManager) {
      const providerCtx = buildBookingEmailContext(
        created,
        'provider',
        created.status === 'pending' ? 'pending' : 'new',
      );
      void notifyUser({
        providerId: created.providerId,
        type: 'booking_new',
        title:
          created.status === 'pending'
            ? `Approval required: ${created.customerName}`
            : `New booking: ${created.customerName}`,
        body: providerCtx.body,
        data: {
          bookingId: created.id,
          providerId: created.providerId,
          status: created.status,
          path: providerCtx.path,
          rows: providerCtx.rows,
          intro: providerCtx.intro,
          ctaLabel: providerCtx.ctaLabel,
        },
      });
    }

    return res.status(201).json(serialized);
  } catch (err: any) {
    // P1: unique violation on the idempotency key = concurrent duplicate submit;
    // replay the winning booking instead of creating a second one.
    if (
      idempotencyKey &&
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002'
    ) {
      const replay = await prisma.booking
        .findUnique({ where: { idempotencyKey } })
        .catch(() => null);
      if (replay) return res.status(200).json(serializeBooking(replay));
    }
    if (err?.status === 409) {
      return conflictError(res, err.message);
    }
    if (err?.status === 404) {
      return notFound(res, 'Time slot');
    }
    logger.error({ err }, '[bookings] Create error:');
    return internalError(res, 'creating booking');
  }
});

// ── POST /api/bookings/bulk (Recurring / Advance Manual Bookings) ──
router.post('/bulk', requireAuth, validate(bulkBookingSchema), async (req, res) => {
  try {
    const authUser = req.authUser!;
    const { provider_id: providerId, series_id, items } = req.body;
    if (!(await canManageProvider(authUser, providerId))) {
      return accessDenied(res, 'You do not have permission to schedule bookings for this business.');
    }
    const provider = await prisma.provider.findUnique({ where: { id: providerId } });
    if (!provider || !provider.isActive) return notFound(res, 'Business');

    const seriesId = series_id || `series-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const result = await prisma.$transaction(async (tx) => {
      const createdList = [];
      const skipped: Array<{ date: string; start_time: string; reason: string }> = [];

      for (let idx = 0; idx < items.length; idx += 1) {
        const item = items[idx];
        const proId = item.professional_id ? String(item.professional_id) : null;

        if (proId) {
          const conflict = await tx.booking.findFirst({
            where: {
              providerId,
              professionalId: proId,
              date: item.date,
              status: { in: ['pending', 'confirmed'] },
              startTime: { lt: item.end_time },
              endTime: { gt: item.start_time },
            },
          });
          if (conflict) {
            skipped.push({
              date: item.date,
              start_time: item.start_time,
              reason: `Conflicts with ${conflict.customerName} (${conflict.startTime}–${conflict.endTime})`,
            });
            continue;
          }
        }

        let resolvedSlotId: string | null = null;
        if (proId) {
          const slot = await tx.slot.findFirst({
            where: { providerId, professionalId: proId, date: item.date, startTime: item.start_time, status: 'open' },
          });
          if (slot) {
            const claimed = await tx.slot.updateMany({
              where: { id: slot.id, status: 'open' },
              data: { status: 'booked' },
            });
            if (claimed.count > 0) resolvedSlotId = slot.id;
          }
        }

        const email = String(item.customer_email || '').toLowerCase().trim();
        const matchedUser = email
          ? await tx.user.findUnique({ where: { email }, select: { id: true } })
          : null;
        const price =
          item.price === null || item.price === undefined || item.price === ''
            ? null
            : new Prisma.Decimal(Number(item.price));

        const booking = await tx.booking.create({
          data: {
            providerId,
            providerName: provider.name,
            serviceId: item.service_id ? String(item.service_id) : null,
            serviceName: item.service_name,
            professionalId: proId,
            professionalName: item.professional_name ? String(item.professional_name) : null,
            slotId: resolvedSlotId,
            customerId: matchedUser?.id ?? null,
            customerName: item.customer_name.trim(),
            customerEmail: email,
            customerPhone: String(item.customer_phone || ''),
            date: item.date,
            startTime: item.start_time,
            endTime: item.end_time,
            price,
            notes: String(item.notes || ''),
            metadata: {
              manual_booking: true,
              series_id: seriesId,
              series_occurrence: idx + 1,
              series_total: items.length,
            } as Prisma.InputJsonValue,
            status: item.status || 'confirmed',
          },
        });

        if (resolvedSlotId) {
          await tx.slot.update({ where: { id: resolvedSlotId }, data: { bookingId: booking.id } });
        }
        createdList.push(booking);
      }
      return { createdList, skipped };
    });

    for (const b of result.createdList) {
      recordBookingCreated();
      broadcastEvent('booking:created', { booking: serializeBooking(b) }, { providerId: b.providerId, customerId: b.customerId });
    }

    if (result.createdList.length > 0) {
      const first = result.createdList[0];
      logAudit({
        entity: 'Booking',
        entityId: first.id,
        action: 'bulk_create',
        actorId: authUser.id,
        actorEmail: authUser.email,
        actorRole: authUser.role,
        ipAddress: getClientIp(req),
        providerId,
        justification: `Scheduled ${result.createdList.length} advance bookings for ${first.customerName}`,
      });
      if (first.customerEmail || first.customerId) {
        const seriesCtx = buildBookingEmailContext(first, 'customer', 'series', {
          managePath: bookingManagePath(first),
          address: [provider.street, provider.city].filter(Boolean).join(', '),
          extraNote: `${result.createdList.length} sessions scheduled.`,
        });
        void notifyUser({
          userId: first.customerId,
          email: first.customerEmail,
          type: 'booking_series_confirmed',
          title: `${result.createdList.length} appointments scheduled at ${provider.name}`,
          body: seriesCtx.body,
          data: {
            seriesId,
            providerId,
            count: result.createdList.length,
            bookingId: first.id,
            path: seriesCtx.path,
            rows: seriesCtx.rows,
            intro: seriesCtx.intro,
            ctaLabel: seriesCtx.ctaLabel,
          },
        });
      }
    }

    return res.status(201).json({
      series_id: seriesId,
      created: result.createdList.map(serializeBooking),
      skipped: result.skipped,
      createdCount: result.createdList.length,
      skippedCount: result.skipped.length,
    });
  } catch (err) {
    logger.error({ err }, '[bookings] Bulk create error:');
    return internalError(res, 'scheduling recurring bookings');
  }
});

// ── POST /api/bookings/ack-today ──
// P5a: implicit provider acknowledgment — opening the Today board marks the
// day's pending/confirmed bookings as seen. Feeds the no-show guard in cron.
router.post('/ack-today', requireAuth, validate(bookingAckSchema), async (req, res) => {
  try {
    const authUser = req.authUser!;
    const providerId = String(req.body.provider_id);
    if (!(await canManageProvider(authUser, providerId))) {
      return accessDenied(res, 'You do not have permission to acknowledge bookings for this business.');
    }
    const { dateStr: today } = businessNow();
    const result = await prisma.booking.updateMany({
      where: {
        providerId,
        date: today,
        status: { in: ['pending', 'confirmed'] },
        providerAckAt: null,
      },
      data: { providerAckAt: new Date() },
    });
    return res.json({ success: true, acked: result.count });
  } catch (err) {
    logger.error({ err }, '[bookings] Ack-today error:');
    return internalError(res, "acknowledging today's bookings");
  }
});

// ── POST /api/bookings/:id/confirm — provider confirms attendance (>90% WS3) ──
router.post('/:id/confirm', requireAuth, async (req, res) => {
  try {
    const id = String(req.params.id);
    const b = await prisma.booking.findUnique({ where: { id } });
    if (!b) return notFound(res, 'Booking');
    if (!(await canManageProvider(req.authUser!, b.providerId))) {
      return accessDenied(res, 'Only the business can confirm attendance.');
    }
    const updated = await prisma.booking.update({ where: { id }, data: { providerConfirmedAt: new Date() } });
    await prisma.bookingIncident.updateMany({
      where: { bookingId: id, type: 'provider_unconfirmed', status: { in: ['open', 'recovering'] } },
      data: { status: 'resolved', resolvedAt: new Date() },
    });
    broadcastEvent('booking:updated', { booking: serializeBooking(updated) }, { providerId: b.providerId, customerId: b.customerId });
    const ctx = buildBookingEmailContext(updated, 'customer', 'approved', { managePath: bookingManagePath(updated) });
    void notifyUser({
      userId: b.customerId,
      email: b.customerEmail,
      type: 'booking_provider_confirmed',
      title: `Confirmed: ${b.providerName} is expecting you`,
      body: ctx.body,
      data: { bookingId: id, providerId: b.providerId, path: ctx.path, rows: ctx.rows, intro: 'The business has confirmed your appointment.', ctaLabel: ctx.ctaLabel },
    });
    return res.json(serializeBooking(updated));
  } catch (err) {
    logger.error({ err }, '[bookings] Confirm error:');
    return internalError(res, 'confirming attendance');
  }
});

// ── POST /api/bookings/:id/arrived — provider marks customer served ──
router.post('/:id/arrived', requireAuth, async (req, res) => {
  try {
    const id = String(req.params.id);
    const b = await prisma.booking.findUnique({ where: { id } });
    if (!b) return notFound(res, 'Booking');
    if (!(await canManageProvider(req.authUser!, b.providerId))) {
      return accessDenied(res, 'Only the business can mark arrival.');
    }
    const updated = await prisma.booking.update({ where: { id }, data: { arrivedAt: new Date() } });
    await prisma.bookingIncident.updateMany({
      where: { bookingId: id, type: 'unserved', status: { in: ['open', 'recovering'] } },
      data: { status: 'resolved', resolvedAt: new Date() },
    });
    return res.json(serializeBooking(updated));
  } catch (err) {
    logger.error({ err }, '[bookings] Arrived error:');
    return internalError(res, 'marking arrival');
  }
});

// ── POST /api/bookings/:id/report-issue — customer reports a problem (>90% WS1) ──
router.post('/:id/report-issue', optionalAuth, async (req, res) => {
  try {
    const id = String(req.params.id);
    const b = await prisma.booking.findUnique({ where: { id } });
    if (!b) return notFound(res, 'Booking');
    const linkClaims = req.body?.token ? verifyBookingLink(req.body.token) : null;
    const authUser = req.authUser;
    const owns = authUser && (b.customerId === authUser.id || b.customerEmail.toLowerCase() === authUser.email.toLowerCase());
    const manages = authUser ? await canManageProvider(authUser, b.providerId) : false;
    if (!owns && !manages && !(linkClaims && linkClaims.bookingId === id)) {
      return accessDenied(res, 'You cannot report on this booking.');
    }
    const detail = String(req.body?.detail || 'Customer reported a problem.').slice(0, 500);
    await raiseIncident(b, 'customer_reported', detail);
    return res.json({ success: true });
  } catch (err) {
    logger.error({ err }, '[bookings] Report-issue error:');
    return internalError(res, 'reporting issue');
  }
});

// ── POST /api/bookings/waitlist — join the waitlist (>90% WS6) ──
router.post('/waitlist', optionalAuth, async (req, res) => {
  try {
    const body = req.body || {};
    const providerId = String(body.provider_id || '').trim();
    const email = String(body.email || '').toLowerCase().trim();
    const dateFrom = String(body.date_from || '').trim();
    const dateTo = String(body.date_to || '').trim();
    if (!providerId || !email || !dateFrom || !dateTo) {
      return badRequest(res, 'provider_id, email, date_from and date_to are required.');
    }
    const entry = await prisma.slotWaitlist.create({
      data: {
        providerId,
        serviceId: body.service_id ? String(body.service_id) : null,
        email,
        customerId: req.authUser?.id ?? null,
        dateFrom,
        dateTo,
      },
    });
    return res.status(201).json({ success: true, id: entry.id });
  } catch (err) {
    logger.error({ err }, '[bookings] Waitlist error:');
    return internalError(res, 'joining waitlist');
  }
});

// ── GET /api/bookings/incidents — provider/master incident feed ──
router.get('/incidents', requireAuth, async (req, res) => {
  try {
    const authUser = req.authUser!;
    const where = authUser.role === 'master' ? {} : { providerId: authUser.providerId ?? '__none__' };
    const items = await prisma.bookingIncident.findMany({
      where,
      orderBy: { detectedAt: 'desc' },
      take: 100,
      include: { booking: true },
    });
    return res.json({ items });
  } catch (err) {
    logger.error({ err }, '[bookings] Incidents error:');
    return internalError(res, 'loading incidents');
  }
});

// ── GET /api/bookings/resolve ──
// P4′: resolves a booking via signed manage-link (no session) or session ownership.
router.get('/resolve', optionalAuth, async (req, res) => {
  try {
    const token = req.query.token ? String(req.query.token) : null;
    const bookingId = req.query.booking_id ? String(req.query.booking_id) : null;

    let booking = null;
    if (token) {
      const claims = verifyBookingLink(token);
      if (!claims) return unauthorized(res, 'This link is invalid or has expired.');
      booking = await prisma.booking.findUnique({ where: { id: claims.bookingId } });
    } else if (bookingId) {
      if (!req.authUser) return unauthorized(res);
      const candidate = await prisma.booking.findUnique({ where: { id: bookingId } });
      if (candidate) {
        const owns =
          candidate.customerId === req.authUser.id ||
          candidate.customerEmail.toLowerCase() === req.authUser.email.toLowerCase() ||
          (await canManageProvider(req.authUser, candidate.providerId));
        if (owns) booking = candidate;
      }
    } else {
      return badRequest(res, 'A token or booking_id is required.');
    }
    if (!booking) return notFound(res, 'Booking');
    return res.json({ booking: serializeBooking(booking) });
  } catch (err) {
    logger.error({ err }, '[bookings] Resolve error:');
    return internalError(res, 'resolving booking link');
  }
});

// ── PUT & PATCH /api/bookings/:id ──
async function handleUpdateBooking(req: Request, res: Response) {
  try {
    const authUser = req.authUser;
    const id = String(req.params.id);
    const existing = await prisma.booking.findUnique({ where: { id } });
    if (!existing) return notFound(res, 'Booking');

    const body = req.body || {};
    const newStatus = body.status as
      | 'pending'
      | 'confirmed'
      | 'completed'
      | 'cancelled'
      | 'no_show'
      | undefined;

    // P4′: a valid signed manage-link may cancel without a login session.
    const linkClaims = !authUser && body.token ? verifyBookingLink(body.token) : null;
    if (!authUser && !linkClaims) return unauthorized(res);
    if (linkClaims) {
      if (linkClaims.bookingId !== id) {
        return accessDenied(res, 'This link does not match the booking.');
      }
      if (newStatus !== 'cancelled') {
        return accessDenied(res, 'Signed links may only cancel. Use reschedule to change the time.');
      }
    }

    const permission = authUser
      ? await canMutateBooking(authUser, existing, newStatus)
      : { allowed: true as const };
    if (!permission.allowed) {
      return accessDenied(res, permission.reason || 'Access denied.');
    }

    const isManager = authUser ? await canManageProvider(authUser, existing.providerId) : false;

    const updated = await prisma.$transaction(async (tx) => {
      const data: Prisma.BookingUpdateInput = {};
      if (newStatus && (BOOKING_STATUSES as readonly string[]).includes(newStatus)) {
        data.status = newStatus;
      }
      if (isManager) {
        if (body.reminder_sent_at !== undefined || body.reminderSentAt !== undefined) {
          const val = body.reminder_sent_at ?? body.reminderSentAt;
          data.reminderSentAt = val ? new Date(val) : null;
        }
        if (body.notes !== undefined) {
          data.notes = String(body.notes);
        }
        if (
          body.metadata !== undefined &&
          body.metadata &&
          typeof body.metadata === 'object' &&
          !Array.isArray(body.metadata)
        ) {
          const prevMeta =
            existing.metadata &&
            typeof existing.metadata === 'object' &&
            !Array.isArray(existing.metadata)
              ? (existing.metadata as Record<string, unknown>)
              : {};
          data.metadata = {
            ...prevMeta,
            ...(body.metadata as Record<string, unknown>),
          } as Prisma.InputJsonValue;
        }
      }

      const b = await tx.booking.update({
        where: { id },
        data,
      });

      // Automatically release the linked slot if the booking is cancelled
      if (newStatus === 'cancelled' && existing.slotId) {
        await tx.slot.updateMany({
          where: { id: existing.slotId },
          data: {
            status: 'open',
            bookingId: null,
          },
        });
      }

      return b;
    });

    if (newStatus === 'cancelled') {
      recordBookingCancelled();
      if (existing.slotId) {
        void notifyWaitlistForSlot({
          id: existing.slotId,
          providerId: existing.providerId,
          serviceId: existing.serviceId,
          date: existing.date,
          startTime: existing.startTime,
        });
      }
      if (isManager && (existing.status === 'confirmed' || existing.status === 'pending')) {
        void raiseIncident(updated, 'provider_cancelled', 'Business cancelled the appointment.');
      }
    }

    const beforeObj = serializeBooking(existing) as unknown as Record<string, unknown>;
    const afterObj = serializeBooking(updated) as unknown as Record<string, unknown>;

    logAudit({
      entity: 'Booking',
      entityId: updated.id,
      action: newStatus ? `status_${newStatus}` : 'update',
      actorId: authUser?.id ?? 'signed-link',
      actorEmail: authUser?.email ?? existing.customerEmail,
      actorRole: authUser?.role ?? 'customer',
      changes: computeChanges(beforeObj, afterObj),
      ipAddress: getClientIp(req),
      providerId: updated.providerId,
    });

    broadcastEvent(
      'booking:updated',
      { booking: afterObj },
      { providerId: updated.providerId, customerId: updated.customerId },
    );

    if (newStatus === 'cancelled' && existing.slotId) {
      broadcastEvent(
        'slot:updated',
        {
          slot: {
            id: existing.slotId,
            provider_id: existing.providerId,
            status: 'open',
            booking_id: null,
            date: existing.date,
            start_time: existing.startTime,
            end_time: existing.endTime,
          },
        },
        { providerId: existing.providerId, public: true },
      );
    }

    // Notify customer (and business when cancelled by customer) on approval / cancellation
    if (newStatus && newStatus !== existing.status) {
      if (newStatus === 'confirmed' && existing.status === 'pending') {
        const approvedCtx = buildBookingEmailContext(updated, 'customer', 'approved', {
          managePath: bookingManagePath(updated),
          address: await providerAddress(updated.providerId),
        });
        void notifyUser({
          userId: updated.customerId,
          email: updated.customerEmail,
          type: 'booking_approved',
          title: `Booking approved by ${updated.providerName}`,
          body: approvedCtx.body,
          data: {
            bookingId: updated.id,
            providerId: updated.providerId,
            status: 'confirmed',
            path: approvedCtx.path,
            rows: approvedCtx.rows,
            intro: approvedCtx.intro,
            ctaLabel: approvedCtx.ctaLabel,
          },
        });
      } else if (newStatus === 'cancelled') {
        const cancelledCtx = buildBookingEmailContext(updated, 'customer', 'cancelled', {
          managePath: bookingManagePath(updated),
          address: await providerAddress(updated.providerId),
        });
        void notifyUser({
          userId: updated.customerId,
          email: updated.customerEmail,
          type: 'booking_cancelled',
          title: `Appointment cancelled — ${updated.providerName}`,
          body: cancelledCtx.body,
          data: {
            bookingId: updated.id,
            providerId: updated.providerId,
            status: 'cancelled',
            path: cancelledCtx.path,
            rows: cancelledCtx.rows,
            intro: cancelledCtx.intro,
            ctaLabel: cancelledCtx.ctaLabel,
          },
        });
        if (!isManager) {
          const cancelProvCtx = buildBookingEmailContext(updated, 'provider', 'cancelled_by_customer');
          void notifyUser({
            providerId: updated.providerId,
            type: 'booking_cancelled_by_customer',
            title: `Booking cancelled by ${updated.customerName}`,
            body: cancelProvCtx.body,
            data: {
              bookingId: updated.id,
              providerId: updated.providerId,
              path: cancelProvCtx.path,
              rows: cancelProvCtx.rows,
              intro: cancelProvCtx.intro,
              ctaLabel: cancelProvCtx.ctaLabel,
            },
          });
        }
      }
    }

    return res.json(afterObj);
  } catch (err) {
    logger.error({ err }, '[bookings] Update error:');
    return internalError(res, 'updating booking');
  }
}

// ── POST /api/bookings/:id/reschedule ──
// P4′: atomic swap — claim the new slot and release the old in ONE transaction.
router.post('/:id/reschedule', optionalAuth, async (req, res) => {
  try {
    const id = String(req.params.id);
    const body = req.body || {};
    const slotId = String(body.slot_id || body.slotId || '').trim();
    if (!slotId) return badRequest(res, 'A new time slot is required.');

    const existing = await prisma.booking.findUnique({ where: { id } });
    if (!existing) return notFound(res, 'Booking');

    const linkClaims = body.token ? verifyBookingLink(body.token) : null;
    if (body.token && (!linkClaims || linkClaims.bookingId !== id)) {
      return accessDenied(res, 'This link is invalid or has expired.');
    }
    const authUser = req.authUser;
    const viaLink = Boolean(linkClaims);
    if (!viaLink) {
      if (!authUser) return unauthorized(res);
      const manages = await canManageProvider(authUser, existing.providerId);
      const owns =
        existing.customerId === authUser.id ||
        existing.customerEmail.toLowerCase() === authUser.email.toLowerCase();
      if (!manages && !owns) return accessDenied(res, 'You cannot reschedule this booking.');
    }

    if (existing.status !== 'pending' && existing.status !== 'confirmed') {
      return conflictError(res, 'Only upcoming bookings can be rescheduled.');
    }

    // Idempotent retry: already on the requested slot → return current state.
    if (existing.slotId === slotId) {
      return res.json(serializeBooking(existing));
    }

    const isManagerActor = authUser
      ? await canManageProvider(authUser, existing.providerId)
      : false;
    const { dateStr: nowDateStr, timeStr: nowTimeStr } = businessNow();

    const { b: updated, customerNotification } = await prisma.$transaction(async (tx) => {
      const target = await tx.slot.findUnique({ where: { id: slotId } });
      if (!target || target.providerId !== existing.providerId) {
        throw Object.assign(new Error('Selected time slot no longer exists.'), {
          status: 404,
          code: 'NOT_FOUND',
        });
      }
      if (target.serviceId && existing.serviceId && target.serviceId !== existing.serviceId) {
        throw Object.assign(new Error('Pick a slot for the same service.'), {
          status: 400,
          code: 'BAD_REQUEST',
        });
      }
      if (
        !isManagerActor &&
        target.status === 'open' &&
        isSlotExpiredByCutoff(target.date, target.startTime, target.cutoffMinutes, nowDateStr, nowTimeStr)
      ) {
        throw Object.assign(
          new Error('This availability slot has expired and is no longer bookable.'),
          { status: 409, code: 'CONFLICT' },
        );
      }
      const claimed = await tx.slot.updateMany({
        where: { id: slotId, status: 'open' },
        data: { status: 'booked' },
      });
      if (claimed.count === 0) {
        throw Object.assign(
          new Error('This time slot has just been taken. Please pick another slot.'),
          { status: 409, code: 'CONFLICT' },
        );
      }
      if (existing.slotId) {
        await tx.slot.updateMany({
          where: { id: existing.slotId, bookingId: existing.id },
          data: { status: 'open', bookingId: null },
        });
      }
      const pro = await tx.professional.findUnique({
        where: { id: target.professionalId },
        select: { name: true },
      });
      const b = await tx.booking.update({
        where: { id },
        data: {
          slotId: target.id,
          date: target.date,
          startTime: target.startTime,
          endTime: target.endTime,
          professionalId: target.professionalId,
          professionalName: pro?.name ?? existing.professionalName,
          reminderSentAt: null,
          providerAckAt: null,
        },
      });
      await tx.slot.update({ where: { id: target.id }, data: { bookingId: b.id } });

      // P4′ crash-safe: the reschedule confirmation commits WITH the swap.
      const reschedProv = await tx.provider.findUnique({
        where: { id: b.providerId },
        select: { street: true, city: true },
      });
      const reschedCtx = buildBookingEmailContext(b, 'customer', 'rescheduled', {
        managePath: bookingManagePath(b),
        address: [reschedProv?.street, reschedProv?.city].filter(Boolean).join(', '),
        extraNote: `Now ${formatDateHuman(b.date)} at ${formatTime12(b.startTime)}.`,
      });
      const customerNotification =
        b.customerId || b.customerEmail
          ? await enqueueNotificationTx(tx, {
              userId: b.customerId,
              email: b.customerEmail,
              type: 'booking_rescheduled',
              title: `Appointment moved — ${b.providerName}`,
              body: reschedCtx.body,
              data: {
                bookingId: b.id,
                providerId: b.providerId,
                status: b.status,
                path: reschedCtx.path,
                rows: reschedCtx.rows,
                intro: reschedCtx.intro,
                ctaLabel: reschedCtx.ctaLabel,
              },
            })
          : null;

      return { b, customerNotification };
    });

    const beforeObj = serializeBooking(existing) as unknown as Record<string, unknown>;
    const afterObj = serializeBooking(updated) as unknown as Record<string, unknown>;
    logAudit({
      entity: 'Booking',
      entityId: updated.id,
      action: 'reschedule',
      actorId: authUser?.id ?? 'signed-link',
      actorEmail: authUser?.email ?? existing.customerEmail,
      actorRole: authUser?.role ?? 'customer',
      changes: computeChanges(beforeObj, afterObj),
      ipAddress: getClientIp(req),
      providerId: updated.providerId,
    });
    broadcastEvent(
      'booking:updated',
      { booking: afterObj },
      { providerId: updated.providerId, customerId: updated.customerId },
    );
    broadcastEvent(
      'slot:updated',
      {
        slot: {
          id: updated.slotId,
          provider_id: updated.providerId,
          status: 'booked',
          booking_id: updated.id,
          date: updated.date,
          start_time: updated.startTime,
          end_time: updated.endTime,
        },
      },
      { providerId: updated.providerId, public: true },
    );
    if (existing.slotId) {
      broadcastEvent(
        'slot:updated',
        {
          slot: {
            id: existing.slotId,
            provider_id: existing.providerId,
            status: 'open',
            booking_id: null,
            date: existing.date,
            start_time: existing.startTime,
            end_time: existing.endTime,
          },
        },
        { providerId: existing.providerId, public: true },
      );
      void notifyWaitlistForSlot({
        id: existing.slotId,
        providerId: existing.providerId,
        serviceId: existing.serviceId,
        date: existing.date,
        startTime: existing.startTime,
      });
    }
    if (customerNotification) {
      broadcastNotificationRow(customerNotification, {
        bookingId: updated.id,
        providerId: updated.providerId,
        status: updated.status,
        path: bookingManagePath(updated),
      });
    }
    if (!isManagerActor) {
      const moveProvCtx = buildBookingEmailContext(updated, 'provider', 'rescheduled_by_customer', {
        extraNote: `${formatTime12(existing.startTime)} → ${formatTime12(updated.startTime)}.`,
      });
      void notifyUser({
        providerId: updated.providerId,
        type: 'booking_rescheduled_by_customer',
        title: `Booking moved: ${updated.customerName}`,
        body: moveProvCtx.body,
        data: {
          bookingId: updated.id,
          providerId: updated.providerId,
          path: moveProvCtx.path,
          rows: moveProvCtx.rows,
          intro: moveProvCtx.intro,
          ctaLabel: moveProvCtx.ctaLabel,
        },
      });
    }
    return res.json(afterObj);
  } catch (err: any) {
    if (err?.status === 409) return conflictError(res, err.message);
    if (err?.status === 404) return notFound(res, 'Time slot');
    if (err?.status === 400) return badRequest(res, err.message);
    logger.error({ err }, '[bookings] Reschedule error:');
    return internalError(res, 'rescheduling booking');
  }
});

router.put('/:id', optionalAuth, handleUpdateBooking);
router.patch('/:id', optionalAuth, handleUpdateBooking);

// ── POST /api/bookings/:id/remind ──
router.post('/:id/remind', requireAuth, async (req, res) => {
  try {
    const authUser = req.authUser!;
    const id = String(req.params.id);
    const existing = await prisma.booking.findUnique({ where: { id } });
    if (!existing) return notFound(res, 'Booking');

    if (!(await canManageProvider(authUser, existing.providerId))) {
      return accessDenied(res, 'You do not have permission to send reminders for this booking.');
    }

    const updated = await prisma.booking.update({
      where: { id },
      data: { reminderSentAt: new Date() },
    });

    logAudit({
      entity: 'Booking',
      entityId: updated.id,
      action: 'send_reminder',
      actorId: authUser.id,
      actorEmail: authUser.email,
      actorRole: authUser.role,
      ipAddress: getClientIp(req),
      providerId: updated.providerId,
      justification: `Sent appointment reminder to ${updated.customerEmail}`,
    });

    const serialized = serializeBooking(updated);
    broadcastEvent(
      'booking:updated',
      { booking: serialized },
      { providerId: updated.providerId, customerId: updated.customerId },
    );

    const remindCtx = buildBookingEmailContext(updated, 'customer', 'reminder', {
      managePath: bookingManagePath(updated),
      address: await providerAddress(updated.providerId),
    });
    void notifyUser({
      userId: updated.customerId,
      email: updated.customerEmail,
      providerId: updated.providerId,
      type: 'booking_reminder',
      title: `Reminder: ${updated.serviceName} at ${updated.providerName}`,
      body: remindCtx.body,
      data: {
        bookingId: updated.id,
        providerId: updated.providerId,
        path: remindCtx.path,
        rows: remindCtx.rows,
        intro: remindCtx.intro,
        ctaLabel: remindCtx.ctaLabel,
      },
    });

    return res.json(serialized);
  } catch (err) {
    logger.error({ err }, '[bookings] Remind error:');
    return internalError(res, 'sending appointment reminder');
  }
});

export default router;
