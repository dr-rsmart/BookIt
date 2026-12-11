/**
 * Pending Reviews Panel — each business approves or declines its own reviews.
 * New reviews stay private (not counted in public ratings) until approved here.
 */
import { useCallback, useEffect, useState } from 'react';
import { Star } from 'lucide-react';
import { toast } from 'sonner';
import { reviewsApi, type ReviewRecord } from '../../services/api';
import { useSSE } from '../../hooks/useSSE';
import { Button } from '../ui';
import { formatDateHuman } from '../../lib/utils';

export default function PendingReviewsPanel({ providerId }: { providerId: string }) {
  const [pending, setPending] = useState<ReviewRecord[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(() => {
    reviewsApi
      .list(providerId)
      .then((res) => setPending(res.items.filter((r) => r.status === 'pending')))
      .catch(() => setPending([]));
  }, [providerId]);

  useEffect(() => {
    load();
  }, [load]);

  useSSE(['review:created', 'review:updated'], () => load());

  if (pending.length === 0) return null;

  const decide = async (review: ReviewRecord, status: 'published' | 'declined') => {
    setBusyId(review.id);
    try {
      await reviewsApi.setStatus(review.id, status);
      toast.success(status === 'published' ? 'Review approved — now public.' : 'Review declined — it stays private.');
      setPending((prev) => prev.filter((r) => r.id !== review.id));
    } catch (err: any) {
      toast.error(err?.message || 'Could not update the review');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="mt-8 rounded-3xl border border-amber-500/30 bg-amber-500/5 p-5 sm:p-6">
      <h2 className="font-display text-lg text-foreground">
        Reviews awaiting approval ({pending.length})
      </h2>
      <p className="mt-0.5 text-xs text-muted-foreground">
        Only approved reviews appear on your page and count towards your rating.
      </p>
      <div className="mt-4 space-y-3">
        {pending.map((rev) => (
          <div key={rev.id} className="rounded-2xl border border-border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium text-foreground">{rev.customer_name}</p>
              <span className="flex items-center gap-0.5" aria-label={`${rev.rating} out of 5`}>
                {Array.from({ length: 5 }, (_, idx) => (
                  <Star
                    key={idx}
                    className={
                      idx < rev.rating
                        ? 'h-3.5 w-3.5 fill-primary text-primary'
                        : 'h-3.5 w-3.5 text-muted-foreground/40'
                    }
                  />
                ))}
              </span>
            </div>
            {rev.comment && <p className="mt-2 text-sm text-muted-foreground">{rev.comment}</p>}
            <p className="mt-1 text-[11px] text-muted-foreground">
              {formatDateHuman(rev.created_date.slice(0, 10))}
            </p>
            <div className="mt-3 flex gap-2">
              <Button
                size="sm"
                className="rounded-full"
                disabled={busyId === rev.id}
                onClick={() => void decide(rev, 'published')}
              >
                Approve
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="rounded-full"
                disabled={busyId === rev.id}
                onClick={() => void decide(rev, 'declined')}
              >
                Decline
              </Button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
