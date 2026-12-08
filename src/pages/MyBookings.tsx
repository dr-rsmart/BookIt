/**
 * My Bookings Page (`Mk` and `jk` in Base44)
 * ------------------------------------------
 * Displays upcoming reminders banner, Upcoming appointments with cancellation,
 * and Past & cancelled appointments.
 */

import { useState, useEffect, useMemo, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { Clock, User, Phone, Bell, Star, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  bookingsApi,
  reviewsApi,
  type BookingRecord,
  type ReviewRecord,
} from '../services/api';
import { useAuth } from '../context/AuthContext';
import {
  Badge,
  Button,
  ConfirmDialog,
  DialogModal,
  Label,
  Textarea,
  Skeleton,
} from '../components/ui';
import {
  cn,
  todayStr,
  formatDateHuman,
  formatTime12,
  formatZAR,
  STATUS_BADGE_CLASSES,
  formatStatusLabel,
  relativeTimeNotice,
  formatBookingMetadataBadges,
} from '../lib/utils';
import { useSSE } from '../hooks/useSSE';

function CustomerBookingCard({
  booking,
  onCancel,
  existingReview,
  onOpenReview,
  highlighted,
}: {
  booking: BookingRecord;
  onCancel: (b: BookingRecord) => Promise<void>;
  existingReview?: ReviewRecord;
  onOpenReview?: (b: BookingRecord) => void;
  highlighted?: boolean;
}) {
  const rel = relativeTimeNotice(booking.date, booking.start_time);
  const metadataBadges = formatBookingMetadataBadges(booking.metadata);

  return (
    <div
      className={cn(
        'rounded-2xl border bg-card p-5 transition',
        highlighted
          ? 'border-primary/50 shadow-[0_18px_50px_-40px_rgba(225,0,100,0.65)]'
          : 'border-border',
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link
            to={`/providers/${booking.provider_id}`}
            className="font-display text-lg text-foreground hover:text-primary"
          >
            {booking.provider_name}
          </Link>
          <p className="mt-1 text-sm text-muted-foreground">{booking.service_name}</p>
        </div>
        <div className="flex items-center gap-2">
          {rel && booking.status !== 'cancelled' && (
            <Badge variant="outline" className="border-primary/30 bg-primary/5 text-primary">
              {rel}
            </Badge>
          )}
          <Badge variant="outline" className={STATUS_BADGE_CLASSES[booking.status]}>
            {formatStatusLabel(booking.status)}
          </Badge>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Clock className="h-3.5 w-3.5 text-primary/70" />
          {formatDateHuman(booking.date)} · {formatTime12(booking.start_time)}–
          {formatTime12(booking.end_time)}
        </span>
        {booking.professional_name && (
          <span className="flex items-center gap-1.5">
            <User className="h-3.5 w-3.5 text-primary/70" />
            {booking.professional_name}
          </span>
        )}
        {booking.customer_phone && (
          <span className="flex items-center gap-1.5">
            <Phone className="h-3.5 w-3.5 text-primary/70" />
            {booking.customer_phone}
          </span>
        )}
        {formatZAR(booking.price) && (
          <span className="font-medium text-foreground">{formatZAR(booking.price)}</span>
        )}
      </div>

      {metadataBadges.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {metadataBadges.map((b, idx) => (
            <span
              key={`${b.label}-${idx}`}
              className={cn(
                'rounded-full border px-2.5 py-0.5 text-[11px] font-medium',
                b.highlight
                  ? 'border-primary/25 bg-primary/10 text-primary'
                  : 'border-border bg-secondary/50 text-muted-foreground',
              )}
            >
              {b.label}
            </span>
          ))}
        </div>
      )}

      {booking.status !== 'cancelled' &&
        booking.status !== 'completed' &&
        booking.status !== 'no_show' && (
          <div className="mt-4 flex justify-end gap-2">
            <Link to={`/booking/${booking.id}/reschedule`}>
              <Button variant="outline" size="sm" className="rounded-full">
                Reschedule
              </Button>
            </Link>
            <ConfirmDialog
              title="Cancel this appointment?"
              description="The slot will be released for someone else to book."
              confirmLabel="Cancel appointment"
              onConfirm={() => onCancel(booking)}
              trigger={
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-destructive"
                >
                  Cancel booking
                </Button>
              }
            />
          </div>
        )}

      {booking.status === 'completed' && (
        <div className="mt-4 flex items-center justify-end gap-2">
          {existingReview ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/5 px-3 py-1 text-xs font-medium text-primary">
              <Star className="h-3.5 w-3.5 fill-primary text-primary" />
              You rated {existingReview.rating}/5
            </span>
          ) : (
            onOpenReview && (
              <Button
                variant="outline"
                size="sm"
                className="rounded-full"
                onClick={() => onOpenReview(booking)}
              >
                <Star className="mr-1.5 h-3.5 w-3.5 text-primary" /> Leave a review
              </Button>
            )
          )}
        </div>
      )}
    </div>
  );
}

export default function MyBookings() {
  const { user } = useAuth();
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [myReviews, setMyReviews] = useState<Record<string, ReviewRecord>>({});
  const [reviewTarget, setReviewTarget] = useState<BookingRecord | null>(null);
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);
  const [loading, setLoading] = useState(true);

  const loadBookings = useCallback(async () => {
    if (!user) return;
    try {
      const [res, revRes] = await Promise.all([
        bookingsApi.list({ customer_id: user.id, limit: 100 }),
        reviewsApi.mine().catch(() => ({ items: [] })),
      ]);
      setBookings(res.items);
      const map: Record<string, ReviewRecord> = {};
      for (const r of revRes.items) map[r.booking_id] = r;
      setMyReviews(map);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    void loadBookings();
  }, [loadBookings]);

  useSSE(['booking:created', 'booking:updated', 'booking:reminder'], () => {
    void loadBookings();
  });

  const today = todayStr();

  const upcoming = useMemo(
    () => bookings.filter((b) => b.date >= today && b.status !== 'cancelled'),
    [bookings, today],
  );

  const pastAndCancelled = useMemo(
    () => bookings.filter((b) => b.date < today || b.status === 'cancelled'),
    [bookings, today],
  );

  const nextBooking = upcoming[0];
  const nextRel = nextBooking
    ? relativeTimeNotice(nextBooking.date, nextBooking.start_time)
    : null;

  const handleCancel = async (b: BookingRecord) => {
    try {
      await bookingsApi.update(b.id, { status: 'cancelled' });
      toast.success('Appointment cancelled and slot released.');
      void loadBookings();
    } catch (err: any) {
      toast.error(err.message || 'Could not cancel booking');
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-5 sm:py-12">
      <h1 className="font-display text-2xl text-foreground sm:text-3xl">My bookings</h1>
      <p className="mt-2 text-sm text-muted-foreground sm:text-base">
        Everything you’ve booked, and your upcoming reminders.
      </p>

      {loading ? (
        <div className="mt-8 space-y-4">
          <Skeleton className="h-32 rounded-2xl" />
          <Skeleton className="h-32 rounded-2xl" />
        </div>
      ) : (
        <div className="mt-8 space-y-10">
          {nextBooking && (
            <div className="flex items-start gap-4 rounded-3xl border border-primary/25 bg-primary/5 p-6">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                <Bell className="h-4 w-4" />
              </span>
              <div>
                <p className="font-display text-lg text-foreground">
                  {nextRel ? `Reminder — ${nextRel.toLowerCase()}` : 'Coming up'}
                </p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {nextBooking.service_name} at {nextBooking.provider_name} ·{' '}
                  {formatDateHuman(nextBooking.date)} at {formatTime12(nextBooking.start_time)}
                </p>
              </div>
            </div>
          )}

          <section>
            <h2 className="font-display text-xl text-foreground">Upcoming</h2>
            <div className="mt-4 space-y-4">
              {upcoming.length === 0 && (
                <p className="rounded-2xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                  No upcoming appointments. Browse businesses to book your next visit.
                </p>
              )}
              {upcoming.map((b) => (
                <CustomerBookingCard
                  key={b.id}
                  booking={b}
                  highlighted={b.id === nextBooking?.id}
                  onCancel={handleCancel}
                />
              ))}
            </div>
          </section>

          {pastAndCancelled.length > 0 && (
            <section>
              <h2 className="font-display text-xl text-foreground">Past & cancelled</h2>
              <div className="mt-4 space-y-4">
                {pastAndCancelled.map((b) => (
                  <CustomerBookingCard
                    key={b.id}
                    booking={b}
                    onCancel={handleCancel}
                    existingReview={myReviews[b.id]}
                    onOpenReview={(target) => {
                      setRating(5);
                      setComment('');
                      setReviewTarget(target);
                    }}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      <DialogModal
        open={Boolean(reviewTarget)}
        onOpenChange={(o) => !o && setReviewTarget(null)}
        title={reviewTarget ? `Review ${reviewTarget.provider_name}` : 'Leave a review'}
        footer={
          <>
            <Button variant="ghost" onClick={() => setReviewTarget(null)}>
              Cancel
            </Button>
            <Button
              disabled={submittingReview || !reviewTarget}
              onClick={async () => {
                if (!reviewTarget) return;
                setSubmittingReview(true);
                try {
                  await reviewsApi.create({
                    provider_id: reviewTarget.provider_id,
                    booking_id: reviewTarget.id,
                    rating,
                    comment: comment.trim(),
                  });
                  toast.success('Thank you for your review!');
                  setReviewTarget(null);
                  void loadBookings();
                } catch (err: any) {
                  toast.error(err.message || 'Could not submit review');
                } finally {
                  setSubmittingReview(false);
                }
              }}
            >
              {submittingReview && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Submit review
            </Button>
          </>
        }
      >
        <div className="space-y-4 text-sm">
          <div>
            <Label>Your rating</Label>
            <div className="mt-2 flex items-center gap-2">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setRating(n)}
                  className={cn(
                    'flex h-10 w-10 items-center justify-center rounded-xl border transition',
                    n <= rating
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border bg-card text-muted-foreground',
                  )}
                >
                  <Star className={cn('h-5 w-5', n <= rating && 'fill-primary')} />
                </button>
              ))}
            </div>
          </div>
          <div>
            <Label htmlFor="rev-comment">Share your experience (optional)</Label>
            <Textarea
              id="rev-comment"
              rows={3}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="How was your appointment?"
              className="mt-1.5"
            />
          </div>
        </div>
      </DialogModal>
    </div>
  );
}
