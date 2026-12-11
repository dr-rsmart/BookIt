/**
 * Venue Event Routes (/api/venue-events)
 * ------------------------------------
 * Sport Facilities requirement: tournaments & open play with a date, time,
 * court(s) and limited places. One sign-up per account; event courts are
 * blocked from ordinary hire while the event runs.
 */
import { Router } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../prisma.js';
import { logger } from '../logger.js';
import { requireAuth, optionalAuth } from '../middleware/auth.js';
import { logAudit, getClientIp } from '../audit.js';
import { broadcastEvent } from '../sse.js';
import { serializeBooking } from '../serializers.js';
import { canManageProvider } from '../tenantPolicy.js';
import { isValidTimeWindow } from '../overlap.js';
import { businessNow } from '../timezone.js';
import { notifyUser } from '../notifications.js';
import { badRequest, notFound, accessDenied, conflictError, internalError } from '../errorResponse.js';

const router = Router();

/** Ordinary court hires that would clash with an event on the given courts/time. */
async function findCourtHireClashes(
  providerId: string,
  date: string,
  startTime: string,
  endTime: string,
  courtIds: string[],
) {
  if (courtIds.length === 0) return [];
  return prisma.booking.findMany({
    where: {
      providerId,
      date,
      professionalId: { in: courtIds },
      status: { in: ['pending', 'confirmed'] },
      startTime: { lt: endTime },
      endTime: { gt: startTime },
    },
    select: { id: true, startTime: true, endTime: true, professionalName: true, customerName: true },
    take: 5,
  });
}

function serializeEvent(
  e: {
    id: string; providerId: string; name: string; date: string; startTime: string; endTime: string;
    courtIds: string[]; courtLabels: string[]; capacity: number; price: Prisma.Decimal | null;
    notes: string | null; status: string; createdAt: Date; updatedAt: Date;
  },
  signupCount: number,
  signedUp: boolean,
) {
  return {
    id: e.id,
    provider_id: e.providerId,
    name: e.name,
    date: e.date,
    start_time: e.startTime,
    end_time: e.endTime,
    court_ids: e.courtIds || [],
    court_labels: e.courtLabels || [],
    capacity: e.capacity,
    places_left: Math.max(0, e.capacity - signupCount),
    price: e.price != null ? Number(e.price) : null,
    notes: e.notes || '',
    status: e.status,
    signed_up: signedUp,
    created_date: e.createdAt.toISOString(),
    updated_date: e.updatedAt.toISOString(),
  };
}

// GET /api/venue-events?provider_id=...&date=...&date_gte=...
router.get('/', optionalAuth, async (req, res) => {
  try {
    const providerId = String(req.query.provider_id || req.query.providerId || req.authUser?.providerId || '').trim();
    if (!providerId) return badRequest(res, 'Provider ID is required.');
    const date = req.query.date as string | undefined;
    const dateGte = (req.query.date_gte as string | undefined) || businessNow().dateStr;
    const events = await prisma.venueEvent.findMany({
      where: {
        providerId,
        status: 'published',
        ...(date ? { date } : { date: { gte: dateGte } }),
      },
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
      include: { signups: { select: { userId: true, email: true } } },
    });
    const email = req.authUser?.email?.toLowerCase() || '';
    const uid = req.authUser?.id || '';
    return res.json({
      items: events.map((e) =>
        serializeEvent(
          e,
          e.signups.length,
          Boolean(uid && e.signups.some((s) => s.userId === uid || (email && s.email.toLowerCase() === email))),
        ),
      ),
    });
  } catch (err) {
    logger.error({ err }, '[venue-events] List error:');
    return internalError(res, 'listing events');
  }
});

// POST /api/venue-events — owner publishes an event
router.post('/', requireAuth, async (req, res) => {
  try {
    const authUser = req.authUser!;
    const body = req.body || {};
    const providerId = String(body.provider_id || body.providerId || authUser.providerId || '').trim();
    if (!(await canManageProvider(authUser, providerId))) {
      return accessDenied(res, 'You do not have permission to publish events for this business.');
    }
    const name = String(body.name || '').trim();
    const date = String(body.date || '').trim();
    const startTime = String(body.start_time || body.startTime || '').trim();
    const endTime = String(body.end_time || body.endTime || '').trim();
    if (!providerId || !name || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !isValidTimeWindow(startTime, endTime)) {
      return badRequest(res, 'Name, date and a valid start/end time are required.');
    }
    const capacity = Math.max(1, Math.min(1000, Math.round(Number(body.capacity) || 20)));
    const courtIds: string[] = Array.isArray(body.court_ids) ? body.court_ids.map(String) : [];
    const clashes = await findCourtHireClashes(providerId, date, startTime, endTime, courtIds);
    if (clashes.length > 0) {
      const c = clashes[0];
      return conflictError(
        res,
        `Cannot publish: ${c.professionalName || 'a court'} is already hired ${c.startTime}–${c.endTime}. Move or cancel that booking first.`,
      );
    }
    const created = await prisma.venueEvent.create({
      data: {
        providerId,
        name,
        date,
        startTime,
        endTime,
        courtIds,
        courtLabels: Array.isArray(body.court_labels) ? body.court_labels.map(String) : [],
        capacity,
        price:
          body.price === null || body.price === undefined || body.price === ''
            ? null
            : new Prisma.Decimal(Number(body.price)),
        notes: String(body.notes || ''),
      },
    });
    logAudit({
      entity: 'VenueEvent', entityId: created.id, action: 'create',
      actorId: authUser.id, actorEmail: authUser.email, actorRole: authUser.role,
      ipAddress: getClientIp(req), providerId,
      justification: 'Published event ' + name + ' on ' + date,
    });
    broadcastEvent('venue_event:created', { event: serializeEvent(created, 0, false) }, { providerId, public: true });
    return res.status(201).json(serializeEvent(created, 0, false));
  } catch (err) {
    logger.error({ err }, '[venue-events] Create error:');
    return internalError(res, 'creating event');
  }
});

// PATCH /api/venue-events/:id — owner updates or cancels
router.patch('/:id', requireAuth, async (req, res) => {
  try {
    const authUser = req.authUser!;
    const existing = await prisma.venueEvent.findUnique({ where: { id: String(req.params.id) } });
    if (!existing) return notFound(res, 'Event');
    if (!(await canManageProvider(authUser, existing.providerId))) {
      return accessDenied(res, 'You do not have permission to update this event.');
    }
    const body = req.body || {};
    const data: Prisma.VenueEventUpdateInput = {};
    if (body.name !== undefined) data.name = String(body.name).trim();
    if (body.date !== undefined) data.date = String(body.date);
    if (body.start_time !== undefined) data.startTime = String(body.start_time);
    if (body.end_time !== undefined) data.endTime = String(body.end_time);
    if (body.capacity !== undefined) data.capacity = Math.max(1, Math.min(1000, Math.round(Number(body.capacity) || 1)));
    if (Array.isArray(body.court_ids)) data.courtIds = body.court_ids.map(String);
    if (Array.isArray(body.court_labels)) data.courtLabels = body.court_labels.map(String);
    if (body.notes !== undefined) data.notes = String(body.notes);
    if (body.status === 'published' || body.status === 'cancelled') data.status = body.status;

    const nextStatus = (data.status as string | undefined) ?? existing.status;
    if (nextStatus === 'published') {
      const nextDate = (data.date as string | undefined) ?? existing.date;
      const nextStart = (data.startTime as string | undefined) ?? existing.startTime;
      const nextEnd = (data.endTime as string | undefined) ?? existing.endTime;
      if (!isValidTimeWindow(nextStart, nextEnd)) {
        return badRequest(res, 'A valid start and end time are required.');
      }
      const nextCourts = (Array.isArray(body.court_ids) ? body.court_ids.map(String) : existing.courtIds) as string[];
      const clashes = await findCourtHireClashes(existing.providerId, nextDate, nextStart, nextEnd, nextCourts);
      if (clashes.length > 0) {
        const c = clashes[0];
        return conflictError(
          res,
          `Cannot save: ${c.professionalName || 'a court'} is already hired ${c.startTime}–${c.endTime}.`,
        );
      }
    }

    const { updated, cancelledBookings } = await prisma.$transaction(async (tx) => {
      const updated = await tx.venueEvent.update({
        where: { id: existing.id },
        data,
        include: { signups: { select: { userId: true, email: true, bookingId: true } } },
      });
      let cancelledBookings: Awaited<ReturnType<typeof tx.booking.findMany>> = [];
      // Cancelling an event cancels every sign-up booking so customers aren't left confirmed.
      if (existing.status !== 'cancelled' && updated.status === 'cancelled') {
        const bookingIds = updated.signups.map((s) => s.bookingId).filter((v): v is string => Boolean(v));
        if (bookingIds.length > 0) {
          await tx.booking.updateMany({
            where: { id: { in: bookingIds }, status: { in: ['pending', 'confirmed'] } },
            data: { status: 'cancelled' },
          });
          cancelledBookings = await tx.booking.findMany({ where: { id: { in: bookingIds } } });
        }
      }
      return { updated, cancelledBookings };
    });

    for (const b of cancelledBookings) {
      broadcastEvent('booking:updated', { booking: serializeBooking(b) }, { providerId: b.providerId, customerId: b.customerId });
      void notifyUser({
        userId: b.customerId,
        email: b.customerEmail,
        type: 'booking_cancelled',
        title: `Event cancelled — ${b.serviceName}`,
        body: `${existing.name} on ${existing.date} at ${existing.startTime} has been cancelled by ${b.providerName}.`,
        data: { bookingId: b.id, providerId: b.providerId, status: 'cancelled', path: '/my-bookings' },
      });
    }
    if (cancelledBookings.length > 0) {
      logAudit({
        entity: 'VenueEvent', entityId: existing.id, action: 'cancel',
        actorId: authUser.id, actorEmail: authUser.email, actorRole: authUser.role,
        ipAddress: getClientIp(req), providerId: existing.providerId,
        justification: `Cancelled event ${existing.name} and ${cancelledBookings.length} sign-up booking(s)`,
      });
    }
    broadcastEvent('venue_event:updated', { event: serializeEvent(updated, updated.signups.length, false) }, { providerId: existing.providerId, public: true });
    return res.json(serializeEvent(updated, updated.signups.length, false));
  } catch (err) {
    logger.error({ err }, '[venue-events] Update error:');
    return internalError(res, 'updating event');
  }
});

// POST /api/venue-events/:id/signup — one place per account
router.post('/:id/signup', requireAuth, async (req, res) => {
  try {
    const authUser = req.authUser!;
    const event = await prisma.venueEvent.findUnique({
      where: { id: String(req.params.id) },
      include: { signups: { select: { userId: true, email: true } }, provider: true },
    });
    if (!event || event.status !== 'published') return notFound(res, 'Event');
    const email = authUser.email.toLowerCase().trim();
    if (event.signups.some((s) => s.userId === authUser.id || s.email.toLowerCase() === email)) {
      return conflictError(res, 'You have already signed up for this event.');
    }
    if (event.signups.length >= event.capacity) {
      return conflictError(res, 'This event is full.');
    }
    const { signup, booking } = await prisma.$transaction(async (tx) => {
      const count = await tx.eventSignup.count({ where: { eventId: event.id } });
      if (count >= event.capacity) {
        throw Object.assign(new Error('This event is full.'), { status: 409 });
      }
      const signup = await tx.eventSignup.create({
        data: {
          eventId: event.id,
          userId: authUser.id,
          customerName: String(authUser.fullName || authUser.email),
          email,
        },
      });
      const booking = await tx.booking.create({
        data: {
          providerId: event.providerId,
          providerName: event.provider.name,
          serviceName: event.name,
          customerId: authUser.id,
          customerName: String(authUser.fullName || authUser.email),
          customerEmail: email,
          date: event.date,
          startTime: event.startTime,
          endTime: event.endTime,
          price: event.price,
          metadata: {
            event_id: event.id,
            event_name: event.name,
            template_id: 'Sport Facilities',
            court_label: (event.courtLabels || []).join(', '),
          } as Prisma.InputJsonValue,
          status: 'confirmed',
        },
      });
      await tx.eventSignup.update({ where: { id: signup.id }, data: { bookingId: booking.id } });
      return { signup, booking };
    });
    broadcastEvent('booking:created', { booking: serializeBooking(booking) }, { providerId: event.providerId, customerId: authUser.id });
    broadcastEvent('venue_event:updated', { eventId: event.id }, { providerId: event.providerId, public: true });
    return res.status(201).json({ signup_id: signup.id, booking: serializeBooking(booking) });
  } catch (err: any) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return conflictError(res, 'You have already signed up for this event.');
    }
    if (err?.status === 409) return conflictError(res, err.message);
    logger.error({ err }, '[venue-events] Signup error:');
    return internalError(res, 'signing up for event');
  }
});

export default router;
