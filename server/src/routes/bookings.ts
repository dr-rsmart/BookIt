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
import { requireAuth } from '../middleware/auth.js';
import { serializeBooking } from '../serializers.js';
import { logAudit, getClientIp, computeChanges } from '../audit.js';
import { broadcastEvent } from '../sse.js';
import { businessNow } from '../timezone.js';
import { isSlotExpiredByCutoff } from '../overlap.js';
import { recordBookingCreated, recordBookingCancelled } from '../metrics.js';
import { canManageProvider, canMutateBooking, isBusinessStaff } from '../tenantPolicy.js';
import { parsePagination, setPageHeaders } from '../pagination.js';
import { validate, bulkBookingSchema } from '../validation.js';
import { notifyUser } from '../notifications.js';
import { computeProviderReport, csvEscape } from '../report.js';
import {
  badRequest,
  notFound,
  accessDenied,
  conflictError,
  internalError,
} from '../errorResponse.js';

const router = Router();

const BOOKING_STATUSES = ['pending', 'confirmed', 'completed', 'cancelled', 'no_show'] as const;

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
router.post('/', requireAuth, async (req, res) => {
  try {
    const authUser = req.authUser!;
    const body = req.body || {};

    const providerId = String(body.provider_id || body.providerId || '').trim();
    const slotId = body.slot_id || body.slotId || null;
    const serviceId = body.service_id || body.serviceId || null;
    const professionalId = body.professional_id || body.professionalId || null;
    const date = String(body.date || '').trim();
    const startTime = String(body.start_time || body.startTime || '').trim();
    const endTime = String(body.end_time || body.endTime || '').trim();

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

    const rawPrice = body.price;
    const price =
      rawPrice === null || rawPrice === undefined || rawPrice === ''
        ? null
        : new Prisma.Decimal(Number(rawPrice));

    const { dateStr: nowDateStr, timeStr: nowTimeStr } = businessNow();

    const created = await prisma.$transaction(async (tx) => {
      let resolvedSlotId: string | null = slotId ? String(slotId) : null;

      if (resolvedSlotId) {
        const targetSlot = await tx.slot.findUnique({ where: { id: resolvedSlotId } });
        if (!targetSlot) {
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
      } else if (professionalId) {
        // If a manual booking is created at a custom time that matches an open slot, claim it automatically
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
          professionalName:
            body.professional_name || body.professionalName
              ? String(body.professional_name || body.professionalName)
              : null,
          slotId: resolvedSlotId,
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

      return booking;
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

    void notifyUser({
      userId: created.customerId,
      email: created.customerEmail,
      type: created.status === 'pending' ? 'booking_pending' : 'booking_confirmed',
      title:
        created.status === 'pending'
          ? `Booking request sent to ${created.providerName}`
          : `Booking confirmed at ${created.providerName}`,
      body:
        created.status === 'pending'
          ? `Your request for ${created.serviceName} on ${created.date} at ${created.startTime} is awaiting business approval.`
          : `You're booked for ${created.serviceName} on ${created.date} at ${created.startTime}.`,
      data: { bookingId: created.id, providerId: created.providerId, status: created.status },
    });

    if (!isManager) {
      void notifyUser({
        providerId: created.providerId,
        type: 'booking_new',
        title:
          created.status === 'pending'
            ? `Approval required: ${created.customerName}`
            : `New booking: ${created.customerName}`,
        body: `${created.serviceName} on ${created.date} at ${created.startTime}.`,
        data: { bookingId: created.id, providerId: created.providerId, status: created.status },
      });
    }

    return res.status(201).json(serialized);
  } catch (err: any) {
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
        void notifyUser({
          userId: first.customerId,
          email: first.customerEmail,
          type: 'booking_series_confirmed',
          title: `${result.createdList.length} appointments scheduled at ${provider.name}`,
          body: `${first.serviceName} starting ${first.date} at ${first.startTime} (${result.createdList.length} sessions).`,
          data: { seriesId, providerId, count: result.createdList.length },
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

// ── PUT & PATCH /api/bookings/:id ──
async function handleUpdateBooking(req: Request, res: Response) {
  try {
    const authUser = req.authUser!;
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

    const permission = await canMutateBooking(authUser, existing, newStatus);
    if (!permission.allowed) {
      return accessDenied(res, permission.reason || 'Access denied.');
    }

    const isManager = await canManageProvider(authUser, existing.providerId);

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
    }

    const beforeObj = serializeBooking(existing) as unknown as Record<string, unknown>;
    const afterObj = serializeBooking(updated) as unknown as Record<string, unknown>;

    logAudit({
      entity: 'Booking',
      entityId: updated.id,
      action: newStatus ? `status_${newStatus}` : 'update',
      actorId: authUser.id,
      actorEmail: authUser.email,
      actorRole: authUser.role,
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
        void notifyUser({
          userId: updated.customerId,
          email: updated.customerEmail,
          type: 'booking_approved',
          title: `Booking approved by ${updated.providerName}`,
          body: `Your appointment for ${updated.serviceName} on ${updated.date} at ${updated.startTime} is confirmed.`,
          data: { bookingId: updated.id, providerId: updated.providerId, status: 'confirmed' },
        });
      } else if (newStatus === 'cancelled') {
        void notifyUser({
          userId: updated.customerId,
          email: updated.customerEmail,
          type: 'booking_cancelled',
          title: `Appointment cancelled — ${updated.providerName}`,
          body: `Your booking for ${updated.serviceName} on ${updated.date} at ${updated.startTime} has been cancelled.`,
          data: { bookingId: updated.id, providerId: updated.providerId, status: 'cancelled' },
        });
        if (!isManager) {
          void notifyUser({
            providerId: updated.providerId,
            type: 'booking_cancelled_by_customer',
            title: `Booking cancelled by ${updated.customerName}`,
            body: `${updated.serviceName} on ${updated.date} at ${updated.startTime} was cancelled and the slot reopened.`,
            data: { bookingId: updated.id, providerId: updated.providerId },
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

router.put('/:id', requireAuth, handleUpdateBooking);
router.patch('/:id', requireAuth, handleUpdateBooking);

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

    void notifyUser({
      userId: updated.customerId,
      email: updated.customerEmail,
      providerId: updated.providerId,
      type: 'booking_reminder',
      title: `Reminder: ${updated.serviceName} at ${updated.providerName}`,
      body: `You have an upcoming appointment on ${updated.date} at ${updated.startTime}.`,
      data: { bookingId: updated.id, providerId: updated.providerId },
    });

    return res.json(serialized);
  } catch (err) {
    logger.error({ err }, '[bookings] Remind error:');
    return internalError(res, 'sending appointment reminder');
  }
});

export default router;
