/**
 * Availability Slot Routes (/api/slots)
 * -------------------------------------
 * Query open/booked slots, bulk-generate availability slots across weeks,
 * update slot status, and remove unbooked slots.
 */

import { Router, type Request, type Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../prisma.js';
import { logger } from '../logger.js';
import { requireAuth, optionalAuth } from '../middleware/auth.js';
import { serializeSlot } from '../serializers.js';
import { logAudit, getClientIp, computeChanges } from '../audit.js';
import { broadcastEvent } from '../sse.js';
import { canManageProvider, isBusinessStaff } from '../tenantPolicy.js';
import {
  filterNonOverlappingSlots,
  isValidTimeWindow,
  timesOverlap,
  isSlotExpiredByCutoff,
} from '../overlap.js';
import { businessNow } from '../timezone.js';
import {
  addMinutes,
  conflictsWithBookings,
  coversWindow,
  pooledSeatsForWindow,
  activeBookingWindows,
  activeVenueEvents,
  courtBlockedByEvent,
} from '../availability.js';
import { inferTemplateId } from '../serializers.js';
import { parsePagination, setPageHeaders } from '../pagination.js';
import { badRequest, notFound, accessDenied, conflictError, internalError } from '../errorResponse.js';

const router = Router();

// ── GET /api/slots ──
router.get('/', optionalAuth, async (req, res) => {
  try {
    const providerId = (req.query.provider_id || req.query.providerId) as string | undefined;
    const professionalId = (req.query.professional_id || req.query.professionalId) as
      | string
      | undefined;
    const serviceId = (req.query.service_id || req.query.serviceId) as string | undefined;
    const date = req.query.date as string | undefined;
    const dateGte = (req.query.date_gte || req.query.date_from) as string | undefined;
    const status = req.query.status as string | undefined;
    const meta = parsePagination(req, { defaultLimit: 300, maxLimit: 1000 });

    if (isBusinessStaff(req.authUser)) {
      if (providerId && providerId !== req.authUser!.providerId) {
        return accessDenied(
          res,
          'Business accounts cannot view availability slots of other businesses.',
        );
      }
    }

    const where: Prisma.SlotWhereInput = {};
    if (isBusinessStaff(req.authUser)) {
      where.providerId = req.authUser!.providerId!;
    } else if (providerId) {
      where.providerId = providerId;
    }
    if (professionalId) where.professionalId = professionalId;
    if (serviceId) where.serviceId = serviceId;
    if (date) {
      where.date = date;
    } else if (dateGte) {
      where.date = { gte: dateGte };
    }
    if (status === 'open' || status === 'booked' || status === 'blocked') {
      where.status = status;
    }

    const [slots, total] = await Promise.all([
      prisma.slot.findMany({
        where,
        orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
        // P2: over-fetch so post-filter cutoff expiry doesn't return short/empty
        // pages while bookable slots exist just beyond the requested window.
        take: Math.min(meta.limit * 3, 1000),
        skip: meta.offset,
      }),
      prisma.slot.count({ where }),
    ]);

    const { dateStr: nowDateStr, timeStr: nowTimeStr } = businessNow();
    const expiredOpenIds: string[] = [];
    const activeSlots = slots.filter((s) => {
      if (
        s.status === 'open' &&
        isSlotExpiredByCutoff(s.date, s.startTime, s.cutoffMinutes, nowDateStr, nowTimeStr)
      ) {
        expiredOpenIds.push(s.id);
        return false;
      }
      return true;
    });

    if (expiredOpenIds.length > 0) {
      await prisma.slot.deleteMany({
        where: {
          id: { in: expiredOpenIds },
          status: 'open',
        },
      });
    }

    // Category requirements: hide open times blocked by bookings + buffer, venue events,
    // or (when a service length is given) times where the person isn't free for the
    // whole service. Restaurants only show times with enough seats for the party.
    const serviceMinutesRaw = Number(req.query.service_minutes ?? req.query.duration_minutes);
    const serviceMinutes =
      Number.isFinite(serviceMinutesRaw) && serviceMinutesRaw > 0 ? Math.min(720, Math.round(serviceMinutesRaw)) : 0;
    const partySizeRaw = Number(req.query.party_size);
    const partySize = Number.isFinite(partySizeRaw) && partySizeRaw > 0 ? Math.round(partySizeRaw) : 0;
    let visibleSlots = activeSlots;
    const openSlots = activeSlots.filter((sl) => sl.status === 'open');
    if (openSlots.length > 0) {
      const providerIds = [...new Set(openSlots.map((sl) => sl.providerId))];
      const providers = await prisma.provider.findMany({
        where: { id: { in: providerIds } },
        select: {
          id: true,
          bookingBufferMinutes: true,
          category: true,
          templateId: true,
          reservationDurationMinutes: true,
        },
      });
      const providerById = new Map(providers.map((p) => [p.id, p]));
      const windowsByProvider = new Map<string, Awaited<ReturnType<typeof activeBookingWindows>>>();
      const eventsByProvider = new Map<string, Awaited<ReturnType<typeof activeVenueEvents>>>();
      const dayOpenByProvider = new Map<string, typeof activeSlots>();
      for (const pid of providerIds) {
        const pidDates = [...new Set(openSlots.filter((sl) => sl.providerId === pid).map((sl) => sl.date))];
        windowsByProvider.set(pid, await activeBookingWindows(pid, pidDates));
        eventsByProvider.set(pid, await activeVenueEvents(pid, pidDates));
        dayOpenByProvider.set(
          pid,
          await prisma.slot.findMany({
            where: { providerId: pid, date: { in: pidDates }, status: { in: ['open', 'booked'] } },
          }),
        );
      }
      visibleSlots = activeSlots.filter((sl) => {
        if (sl.status !== 'open') return true;
        const prov = providerById.get(sl.providerId);
        const tpl = inferTemplateId(prov?.category, prov?.templateId);
        const isCapacity = (sl.capacity ?? 1) > 1 || tpl === 'Restaurants & Cafes';
        const buffer = prov?.bookingBufferMinutes ?? 0;
        const dayOpen = (dayOpenByProvider.get(sl.providerId) ?? []).filter((d) => d.date === sl.date);
        if (tpl === 'Restaurants & Cafes') {
          // Seats are pooled restaurant-wide across sections for the full reservation length.
          const end = addMinutes(sl.startTime, prov?.reservationDurationMinutes ?? 60);
          const pool = pooledSeatsForWindow(dayOpen, sl.startTime, end);
          if (pool && pool.remaining < Math.max(1, partySize)) return false;
          return true;
        }
        const end = !isCapacity && serviceMinutes > 0 ? addMinutes(sl.startTime, serviceMinutes) : sl.endTime;
        if (courtBlockedByEvent({ ...sl, endTime: end }, eventsByProvider.get(sl.providerId) ?? [])) return false;
        if (isCapacity) return true;
        const windows = (windowsByProvider.get(sl.providerId) ?? []).filter(
          (w) => w.professionalId === sl.professionalId,
        );
        if (conflictsWithBookings({ date: sl.date, startTime: sl.startTime, endTime: end }, windows, buffer)) {
          return false;
        }
        if (serviceMinutes > 0) {
          const mine = dayOpen.filter(
            (d) => d.professionalId === sl.professionalId && d.status === 'open' && (d.capacity ?? 1) <= 1,
          );
          if (!coversWindow(sl.startTime, end, mine)) return false;
        }
        return true;
      });
    }

    // Customer view of restaurant times: one entry per time with restaurant-wide seats
    // (e.g. "32/40 seats"), instead of one entry per section.
    let items = visibleSlots.map(serializeSlot);
    if (status === 'open' && !isBusinessStaff(req.authUser) && visibleSlots.length > 0) {
      const restaurantIds = new Set(
        (
          await prisma.provider.findMany({
            where: { id: { in: [...new Set(visibleSlots.map((s) => s.providerId))] } },
            select: { id: true, category: true, templateId: true },
          })
        )
          .filter((p) => inferTemplateId(p.category, p.templateId) === 'Restaurants & Cafes')
          .map((p) => p.id),
      );
      if (restaurantIds.size > 0) {
        const merged = new Map<string, (typeof items)[number]>();
        const out: typeof items = [];
        for (const s of items) {
          if (!restaurantIds.has(s.provider_id)) {
            out.push(s);
            continue;
          }
          const key = s.provider_id + '|' + s.date + '|' + s.start_time + '|' + s.end_time;
          const existing = merged.get(key);
          if (!existing) {
            const copy = { ...s };
            merged.set(key, copy);
            out.push(copy);
          } else {
            existing.capacity = (existing.capacity ?? 1) + (s.capacity ?? 1);
            existing.seats_booked = (existing.seats_booked ?? 0) + (s.seats_booked ?? 0);
          }
        }
        items = out;
      }
    }

    const pageItems = items.slice(0, meta.limit);
    const adjustedTotal = Math.max(
      0,
      total - expiredOpenIds.length - (activeSlots.length - visibleSlots.length) - (visibleSlots.length - items.length),
    );
    setPageHeaders(res, adjustedTotal, meta);
    return res.json({
      items: pageItems,
      total: adjustedTotal,
      limit: meta.limit,
      offset: meta.offset,
    });
  } catch (err) {
    logger.error({ err }, '[slots] List error:');
    return internalError(res, 'listing availability slots');
  }
});

// ── GET /api/slots/next-available ──
// P2: deterministic earliest bookable slot (cutoff-aware, read-only — expiry
// cleanup stays with the cron, so browse traffic never causes writes here).
router.get('/next-available', optionalAuth, async (req, res) => {
  try {
    const providerId = String(req.query.provider_id || req.query.providerId || '').trim();
    if (!providerId) return badRequest(res, 'Provider ID is required.');

    if (isBusinessStaff(req.authUser) && providerId !== req.authUser!.providerId) {
      return accessDenied(res, 'Business accounts cannot view availability of other businesses.');
    }

    const professionalId = (req.query.professional_id || req.query.professionalId) as
      | string
      | undefined;
    const serviceId = (req.query.service_id || req.query.serviceId) as string | undefined;

    const { dateStr: today, timeStr: nowTimeStr } = businessNow();
    const where: Prisma.SlotWhereInput = {
      providerId,
      status: 'open',
      date: { gte: today },
    };
    if (professionalId) where.professionalId = professionalId;
    if (serviceId) where.serviceId = serviceId;

    // Small overflow page so cutoff-expired rows near "now" don't hide the true next slot.
    const candidates = await prisma.slot.findMany({
      where,
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
      take: 30,
    });

    const notExpired = candidates.filter(
      (s) => !isSlotExpiredByCutoff(s.date, s.startTime, s.cutoffMinutes, today, nowTimeStr),
    );
    const naProvider = await prisma.provider.findUnique({
      where: { id: providerId },
      select: { bookingBufferMinutes: true },
    });
    const naBuffer = naProvider?.bookingBufferMinutes ?? 0;
    let naServiceMinutes = 0;
    if (serviceId) {
      const svc = await prisma.service.findUnique({
        where: { id: serviceId },
        select: { durationMinutes: true, providerId: true },
      });
      if (svc && svc.providerId === providerId) naServiceMinutes = svc.durationMinutes || 0;
    }
    const naDates = [...new Set(notExpired.map((s) => s.date))];
    const [naWindows, naEvents, naDayOpen] = await Promise.all([
      activeBookingWindows(providerId, naDates),
      activeVenueEvents(providerId, naDates),
      naServiceMinutes > 0
        ? prisma.slot.findMany({ where: { providerId, date: { in: naDates }, status: 'open' } })
        : Promise.resolve([]),
    ]);
    const next = notExpired.find((s) => {
      const isCapacity = (s.capacity ?? 1) > 1;
      const end = !isCapacity && naServiceMinutes > 0 ? addMinutes(s.startTime, naServiceMinutes) : s.endTime;
      if (courtBlockedByEvent({ ...s, endTime: end }, naEvents)) return false;
      if (isCapacity) return true;
      const windows = naWindows.filter((w) => w.professionalId === s.professionalId);
      if (conflictsWithBookings({ date: s.date, startTime: s.startTime, endTime: end }, windows, naBuffer)) {
        return false;
      }
      if (naServiceMinutes > 0) {
        const mine = naDayOpen.filter(
          (d) => d.date === s.date && d.professionalId === s.professionalId && (d.capacity ?? 1) <= 1,
        );
        if (!coversWindow(s.startTime, end, mine)) return false;
      }
      return true;
    });

    return res.json({ slot: next ? serializeSlot(next) : null });
  } catch (err) {
    logger.error({ err }, '[slots] Next-available error:');
    return internalError(res, 'finding the next available slot');
  }
});

// ── POST /api/slots ──
router.post('/', requireAuth, async (req, res) => {
  try {
    const authUser = req.authUser!;
    const body = req.body || {};
    const providerId = String(body.provider_id || body.providerId || authUser.providerId || '').trim();
    const professionalId = String(body.professional_id || body.professionalId || '').trim();
    const date = String(body.date || '').trim();
    const startTime = String(body.start_time || body.startTime || '').trim();
    const endTime = String(body.end_time || body.endTime || '').trim();

    if (!providerId || !professionalId || !date || !startTime || !endTime) {
      return badRequest(res, 'Provider, professional, date, start time, and end time are required.');
    }

    if (!isValidTimeWindow(startTime, endTime)) {
      return badRequest(res, 'End time must be after start time (HH:mm format).');
    }

    if (!(await canManageProvider(authUser, providerId))) {
      return accessDenied(res, 'You do not have permission to open slots for this business.');
    }

    const existingOnDay = await prisma.slot.findMany({
      where: { providerId, professionalId, date },
      select: { startTime: true, endTime: true },
    });

    if (existingOnDay.some((ex) => timesOverlap(startTime, endTime, ex.startTime, ex.endTime))) {
      return conflictError(res, 'This time slot overlaps with an existing slot for this professional.');
    }

    const rawCutoff = body.cutoff_minutes ?? body.cutoffMinutes;
    const cutoffMinutes =
      rawCutoff !== undefined && rawCutoff !== null && !Number.isNaN(Number(rawCutoff))
        ? Math.max(0, Math.min(1440, Math.round(Number(rawCutoff))))
        : 15;

    const rawCapacity = body.capacity;
    const capacity =
      rawCapacity !== undefined && rawCapacity !== null && !Number.isNaN(Number(rawCapacity))
        ? Math.max(1, Math.min(1000, Math.round(Number(rawCapacity))))
        : 1;

    const created = await prisma.slot.create({
      data: {
        providerId,
        professionalId,
        serviceId: body.service_id || body.serviceId || null,
        date,
        startTime,
        endTime,
        cutoffMinutes,
        capacity,
        status: body.status === 'blocked' ? 'blocked' : 'open',
      },
    });

    const serialized = serializeSlot(created);
    broadcastEvent('slot:created', { slot: serialized }, { providerId });
    return res.status(201).json(serialized);
  } catch (err) {
    logger.error({ err }, '[slots] Create error:');
    return internalError(res, 'creating slot');
  }
});

// ── POST /api/slots/bulk ──
router.post('/bulk', requireAuth, async (req, res) => {
  try {
    const authUser = req.authUser!;
    const items = Array.isArray(req.body)
      ? req.body
      : Array.isArray(req.body?.items)
        ? req.body.items
        : [];

    if (items.length === 0) {
      return badRequest(res, 'At least one slot is required.');
    }

    const providerId = String(
      items[0].provider_id || items[0].providerId || authUser.providerId || '',
    ).trim();

    if (!(await canManageProvider(authUser, providerId))) {
      return accessDenied(res, 'You do not have permission to open slots for this business.');
    }

    interface CandidateSlot {
      providerId: string;
      professionalId: string;
      serviceId: string | null;
      date: string;
      startTime: string;
      endTime: string;
      cutoffMinutes: number;
      capacity: number;
      status: 'open' | 'blocked';
    }

    const batchCutoffRaw = req.body?.cutoff_minutes ?? req.body?.cutoffMinutes;

    const candidates: CandidateSlot[] = items.map((item: any) => {
      const itemCutoffRaw = item.cutoff_minutes ?? item.cutoffMinutes ?? batchCutoffRaw;
      const parsedCutoff =
        itemCutoffRaw !== undefined && itemCutoffRaw !== null && !Number.isNaN(Number(itemCutoffRaw))
          ? Math.max(0, Math.min(1440, Math.round(Number(itemCutoffRaw))))
          : 15;
      return {
        providerId: String(item.provider_id || item.providerId || providerId),
        professionalId: String(item.professional_id || item.professionalId),
        serviceId: (item.service_id || item.serviceId || null) as string | null,
        date: String(item.date),
        startTime: String(item.start_time || item.startTime),
        endTime: String(item.end_time || item.endTime),
        cutoffMinutes: parsedCutoff,
        capacity: (() => {
          const raw = item.capacity ?? req.body?.capacity;
          const n = Number(raw);
          return Number.isFinite(n) && n >= 1 ? Math.min(1000, Math.round(n)) : 1;
        })(),
        status: (item.status === 'blocked' ? 'blocked' : 'open') as 'open' | 'blocked',
      };
    });

    const dates: string[] = [...new Set(candidates.map((c) => c.date))];
    const proIds: string[] = [...new Set(candidates.map((c) => c.professionalId))];

    const existingSlots = await prisma.slot.findMany({
      where: {
        providerId,
        professionalId: { in: proIds },
        date: { in: dates },
      },
      select: {
        date: true,
        professionalId: true,
        startTime: true,
        endTime: true,
      },
    });

    const { accepted, skippedCount } = filterNonOverlappingSlots(candidates, existingSlots);

    // Category requirement: overlapping open times are an explicit error, not a silent skip.
    if (skippedCount > 0) {
      return conflictError(res, 'Cannot add: some slots overlap existing availability.');
    }

    const result =
      accepted.length > 0
        ? await prisma.slot.createMany({
            data: accepted,
            skipDuplicates: true,
          })
        : { count: 0 };

    if (candidates.length > 0) {
      await prisma.provider
        .update({
          where: { id: providerId },
          data: { slotCutoffMinutes: candidates[0].cutoffMinutes },
        })
        .catch(() => {
          // ignore if provider update fails
        });
    }

    logAudit({
      entity: 'Slot',
      entityId: providerId,
      action: 'bulk_create',
      actorId: authUser.id,
      actorEmail: authUser.email,
      actorRole: authUser.role,
      ipAddress: getClientIp(req),
      providerId,
      justification: `Opened ${result.count} availability time slots (${skippedCount} overlapping skipped)`,
    });

    broadcastEvent('slots:bulk_created', { count: result.count, skippedCount, providerId }, { providerId });
    return res.status(201).json({ count: result.count, skippedCount });
  } catch (err) {
    logger.error({ err }, '[slots] Bulk create error:');
    return internalError(res, 'creating availability slots');
  }
});

// ── PUT & PATCH /api/slots/:id ──
async function handleUpdateSlot(req: Request, res: Response) {
  try {
    const authUser = req.authUser!;
    const id = String(req.params.id);
    const existing = await prisma.slot.findUnique({ where: { id } });
    if (!existing) return notFound(res, 'Slot');

    if (!(await canManageProvider(authUser, existing.providerId))) {
      return accessDenied(res, 'You do not have permission to update this slot.');
    }

    const body = req.body || {};
    const data: Prisma.SlotUpdateInput = {};
    if (body.status === 'open' || body.status === 'booked' || body.status === 'blocked') {
      data.status = body.status;
    }
    if (body.booking_id !== undefined || body.bookingId !== undefined) {
      data.bookingId = body.booking_id ?? body.bookingId ?? null;
    }

    const updated = await prisma.slot.update({
      where: { id },
      data,
    });

    const beforeObj = serializeSlot(existing) as unknown as Record<string, unknown>;
    const afterObj = serializeSlot(updated) as unknown as Record<string, unknown>;

    logAudit({
      entity: 'Slot',
      entityId: updated.id,
      action: 'update',
      actorId: authUser.id,
      actorEmail: authUser.email,
      actorRole: authUser.role,
      changes: computeChanges(beforeObj, afterObj),
      ipAddress: getClientIp(req),
      providerId: updated.providerId,
    });

    const serialized = serializeSlot(updated);
    broadcastEvent('slot:updated', { slot: serialized }, { providerId: updated.providerId });
    return res.json(serialized);
  } catch (err) {
    logger.error({ err }, '[slots] Update error:');
    return internalError(res, 'updating slot');
  }
}

router.put('/:id', requireAuth, handleUpdateSlot);
router.patch('/:id', requireAuth, handleUpdateSlot);

// ── DELETE /api/slots/:id ──
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const authUser = req.authUser!;
    const id = String(req.params.id);
    const existing = await prisma.slot.findUnique({ where: { id } });
    if (!existing) return notFound(res, 'Slot');

    if (!(await canManageProvider(authUser, existing.providerId))) {
      return accessDenied(res, 'You do not have permission to remove this slot.');
    }

    if (existing.status === 'booked') {
      return badRequest(res, 'Cannot delete a booked slot. Cancel the booking first.');
    }

    await prisma.slot.delete({ where: { id } });

    logAudit({
      entity: 'Slot',
      entityId: id,
      action: 'delete',
      actorId: authUser.id,
      actorEmail: authUser.email,
      actorRole: authUser.role,
      ipAddress: getClientIp(req),
      providerId: existing.providerId,
      justification: `Removed open slot ${existing.date} ${existing.startTime}`,
    });

    broadcastEvent('slot:deleted', { slotId: id }, { providerId: existing.providerId });
    return res.json({ success: true });
  } catch (err) {
    logger.error({ err }, '[slots] Delete error:');
    return internalError(res, 'removing slot');
  }
});

export default router;
