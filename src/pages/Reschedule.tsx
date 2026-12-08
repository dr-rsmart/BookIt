/**
 * Reschedule / Manage Booking (P4′)
 * ----------------------------------
 * Two entries: public signed manage-link `/r/:token` (token is the auth) or
 * session-authenticated `/booking/:id/reschedule` from My Bookings.
 * Atomic swap server-side; 409 recomputes the open-slot list.
 */

import { useState, useEffect, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import { ArrowLeft, Clock, Loader2, Check, MapPin, Flag } from 'lucide-react';
import { toast } from 'sonner';
import {
  bookingsApi,
  slotsApi,
  providersApi,
  type BookingRecord,
  type SlotRecord,
  type ProviderRecord,
} from '../services/api';
import { Button, Skeleton, ConfirmDialog } from '../components/ui';
import {
  cn,
  todayStr,
  addDaysToDateStr,
  formatDateHuman,
  formatTime12,
  formatZAR,
} from '../lib/utils';

export default function Reschedule() {
  const { token, id } = useParams<{ token?: string; id?: string }>();
  const [booking, setBooking] = useState<BookingRecord | null>(null);
  const [provider, setProvider] = useState<ProviderRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedDate, setSelectedDate] = useState(() => todayStr());
  const [slots, setSlots] = useState<SlotRecord[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState<SlotRecord | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<{ kind: 'moved' | 'cancelled'; booking: BookingRecord } | null>(
    null,
  );

  useEffect(() => {
    (async () => {
      try {
        const res = token
          ? await bookingsApi.resolveBooking({ token })
          : await bookingsApi.resolveBooking({ booking_id: id });
        setBooking(res.booking);
        if (res.booking.date >= todayStr()) setSelectedDate(res.booking.date);
        providersApi
          .get(res.booking.provider_id)
          .then(setProvider)
          .catch(() => undefined);
      } catch (err: any) {
        setError(err?.message || 'This link is invalid or has expired.');
      } finally {
        setLoading(false);
      }
    })();
  }, [token, id]);

  const loadSlots = useCallback(async () => {
    if (!booking) return;
    setLoadingSlots(true);
    try {
      const res = await slotsApi.list({
        provider_id: booking.provider_id,
        date: selectedDate,
        status: 'open',
        limit: 200,
      });
      setSlots(
        res.items.filter(
          (s) => !booking.service_id || !s.service_id || s.service_id === booking.service_id,
        ),
      );
    } finally {
      setLoadingSlots(false);
    }
  }, [booking, selectedDate]);

  useEffect(() => {
    void loadSlots();
  }, [loadSlots]);

  const confirmMove = async () => {
    if (!booking || !selectedSlot) return;
    setSubmitting(true);
    try {
      const updated = await bookingsApi.reschedule(booking.id, {
        slot_id: selectedSlot.id,
        ...(token ? { token } : {}),
      });
      setDone({ kind: 'moved', booking: updated });
    } catch (err: any) {
      if (err?.status === 409) {
        toast.info('That slot was just taken — pick another time.');
        setSelectedSlot(null);
        void loadSlots();
      } else {
        toast.error(err?.message || 'Could not reschedule');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const confirmCancel = async () => {
    if (!booking) return;
    try {
      const updated = token
        ? await bookingsApi.cancelWithToken(booking.id, token)
        : await bookingsApi.update(booking.id, { status: 'cancelled' });
      setDone({ kind: 'cancelled', booking: updated });
    } catch (err: any) {
      toast.error(err?.message || 'Could not cancel');
    }
  };

  const reportProblem = async () => {
    if (!booking) return;
    const detail = window.prompt(
      "Tell us what went wrong (e.g. the business didn't show, wrong service, can't make it):",
    );
    if (detail === null) return;
    try {
      await bookingsApi.reportIssue(booking.id, {
        detail: detail.trim() || 'Customer reported a problem.',
        ...(token ? { token } : {}),
      });
      toast.success("Thanks — we've flagged this to the business and will help you rebook.");
    } catch (err: any) {
      toast.error(err?.message || 'Could not report the problem');
    }
  };

  if (loading) {
    return (
      <div className="mx-auto w-full max-w-2xl space-y-5 px-4 py-10">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-64 rounded-3xl" />
      </div>
    );
  }

  if (error || !booking) {
    return (
      <div className="mx-auto w-full max-w-2xl px-4 py-24 text-center">
        <h1 className="font-display text-2xl text-foreground">Link unavailable</h1>
        <p className="mt-2 text-sm text-muted-foreground">{error || 'Booking not found.'}</p>
        <Link to="/" className="mt-6 inline-block">
          <Button className="rounded-full">Back to browsing</Button>
        </Link>
      </div>
    );
  }

  if (done) {
    return (
      <div className="mx-auto w-full max-w-2xl px-4 py-16 text-center">
        <div className="rounded-3xl border border-primary/25 bg-card p-8">
          <Check className="mx-auto h-12 w-12 text-primary" />
          <h1 className="mt-4 font-display text-2xl text-foreground">
            {done.kind === 'moved' ? 'Appointment moved' : 'Appointment cancelled'}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {done.booking.service_name} at {done.booking.provider_name}
            {done.kind === 'moved'
              ? ` — now ${formatDateHuman(done.booking.date)} at ${formatTime12(done.booking.start_time)}.`
              : '. The slot has been released.'}
          </p>
          <Link to={token ? '/' : '/my-bookings'} className="mt-6 inline-block">
            <Button className="rounded-full">{token ? 'Done' : 'Back to my bookings'}</Button>
          </Link>
        </div>
      </div>
    );
  }

  const days = Array.from({ length: 14 }, (_, idx) => addDaysToDateStr(todayStr(), idx));
  const address = provider ? [provider.street, provider.city].filter(Boolean).join(', ') : '';

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-8 sm:py-12">
      <Link
        to={token ? '/' : '/my-bookings'}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" /> {token ? 'BookIt!' : 'My bookings'}
      </Link>
      <h1 className="mt-3 font-display text-2xl text-foreground">Reschedule appointment</h1>

      <div className="mt-5 rounded-2xl border border-border bg-secondary/50 p-5 text-sm">
        <p className="font-medium text-foreground">
          {booking.service_name} · {booking.provider_name}
        </p>
        <p className="mt-1 flex items-center gap-1.5 text-muted-foreground">
          <Clock className="h-3.5 w-3.5 text-primary/70" />
          Currently {formatDateHuman(booking.date)} · {formatTime12(booking.start_time)}–
          {formatTime12(booking.end_time)}
          {formatZAR(booking.price) && ` · ${formatZAR(booking.price)}`}
        </p>
        {address && (
          <p className="mt-1 flex items-center gap-1.5 text-muted-foreground">
            <MapPin className="h-3.5 w-3.5 text-primary/70" /> {address}
          </p>
        )}
      </div>

      <div className="mt-6 space-y-5">
        <div className="no-scrollbar -mx-1 flex snap-x gap-2 overflow-x-auto px-1 pb-1">
          {days.map((d) => (
            <button
              key={d.dateStr}
              type="button"
              onClick={() => {
                setSelectedDate(d.dateStr);
                setSelectedSlot(null);
              }}
              className={cn(
                'flex min-w-[70px] shrink-0 snap-start flex-col items-center rounded-2xl border px-3 py-2.5 transition',
                d.dateStr === selectedDate
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border bg-card hover:border-primary/40',
              )}
            >
              <span className="text-xs uppercase opacity-70">{d.dayShort}</span>
              <span className="font-display text-lg leading-tight">{d.dayNum}</span>
              <span className="text-[11px] opacity-70">{d.monthShort}</span>
            </button>
          ))}
        </div>

        {loadingSlots ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Checking open slots…
          </div>
        ) : slots.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
            No open slots on this day. Try another date.
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4">
            {slots.map((slot) => (
              <button
                key={slot.id}
                type="button"
                onClick={() => setSelectedSlot(slot)}
                className={cn(
                  'rounded-xl border px-3 py-3 text-sm transition',
                  selectedSlot?.id === slot.id
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-card hover:border-primary/40',
                )}
              >
                {formatTime12(slot.start_time)}
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <ConfirmDialog
              title="Cancel this appointment?"
              description="The slot will be released for someone else to book."
              confirmLabel="Cancel appointment"
              onConfirm={confirmCancel}
              trigger={
                <Button variant="ghost" className="text-muted-foreground hover:text-destructive">
                  Cancel booking
                </Button>
              }
            />
            <Button
              variant="ghost"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => void reportProblem()}
            >
              <Flag className="mr-1.5 h-4 w-4" /> Report a problem
            </Button>
          </div>
          <Button
            className="rounded-full"
            disabled={!selectedSlot || submitting}
            onClick={() => void confirmMove()}
          >
            {submitting ? 'Moving…' : 'Confirm new time'}
          </Button>
        </div>
      </div>
    </div>
  );
}