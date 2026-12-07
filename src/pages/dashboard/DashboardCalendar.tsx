import { useState, useEffect, useMemo, useCallback } from 'react';
import { Navigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { bookingsApi, type BookingRecord } from '../../services/api';
import { useMyProvider } from '../../hooks/useMyProvider';
import { useSSE } from '../../hooks/useSSE';
import DashboardSubNav from '../../components/dashboard/DashboardSubNav';
import BookingRow from '../../components/dashboard/BookingRow';
import ManualBookingModal from '../../components/dashboard/ManualBookingModal';
import { Button, Badge, Spinner } from '../../components/ui';
import {
  cn,
  todayStr,
  addDaysToDateStr,
  formatDateHuman,
  formatTime12,
  STATUS_BADGE_CLASSES,
  formatStatusLabel,
  resolveCategoryTemplate,
} from '../../lib/utils';

type ViewMode = 'day' | 'week' | 'month' | 'year';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export default function DashboardCalendar() {
  const { provider, loading } = useMyProvider();
  const [view, setView] = useState<ViewMode>('week');
  const [cursorDate, setCursorDate] = useState(() => todayStr());
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [fetching, setFetching] = useState(false);

  const [y, m] = useMemo(() => cursorDate.split('-').map(Number), [cursorDate]);

  const range = useMemo(() => {
    if (view === 'day') return { from: cursorDate, to: cursorDate };
    if (view === 'week') {
      const [cy, cm, cd] = cursorDate.split('-').map(Number);
      const dt = new Date(cy, cm - 1, cd);
      const dow = (dt.getDay() + 6) % 7;
      const start = addDaysToDateStr(cursorDate, -dow).dateStr;
      const end = addDaysToDateStr(start, 6).dateStr;
      return { from: start, to: end };
    }
    if (view === 'month') {
      const start = `${y}-${String(m).padStart(2, '0')}-01`;
      const lastDay = new Date(y, m, 0).getDate();
      const end = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
      return { from: start, to: end };
    }
    return { from: `${y}-01-01`, to: `${y}-12-31` };
  }, [view, cursorDate, y, m]);

  const loadBookings = useCallback(async () => {
    if (!provider) return;
    setFetching(true);
    try {
      const res = await bookingsApi.list({
        provider_id: provider.id,
        date_gte: range.from,
        date_lte: range.to,
        limit: 500,
      });
      setBookings(res.items);
    } finally {
      setFetching(false);
    }
  }, [provider, range]);

  useEffect(() => {
    void loadBookings();
  }, [loadBookings]);

  useSSE(['booking:created', 'booking:updated'], () => {
    void loadBookings();
  });

  const byDate = useMemo(() => {
    const map: Record<string, BookingRecord[]> = {};
    for (const b of bookings) {
      map[b.date] = map[b.date] || [];
      map[b.date].push(b);
    }
    return map;
  }, [bookings]);

  const stepCursor = (dir: -1 | 1) => {
    if (view === 'day') setCursorDate(addDaysToDateStr(cursorDate, dir).dateStr);
    else if (view === 'week') setCursorDate(addDaysToDateStr(cursorDate, dir * 7).dateStr);
    else if (view === 'month') {
      const dt = new Date(y, m - 1 + dir, 1);
      setCursorDate(`${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-01`);
    } else {
      setCursorDate(`${y + dir}-${String(m).padStart(2, '0')}-01`);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center py-24">
        <Spinner className="h-6 w-6" />
      </div>
    );
  }
  if (!provider) return <Navigate to="/dashboard" replace />;

  const template = resolveCategoryTemplate(provider.category, provider.template_id);

  return (
    <div>
      <DashboardSubNav />
      <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-8 sm:px-5 sm:py-10">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl text-foreground sm:text-3xl">Calendar</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Day, week, month & year view of your appointments.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(['day', 'week', 'month', 'year'] as ViewMode[]).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setView(v)}
                className={cn(
                  'rounded-full border px-3.5 py-1.5 text-xs font-medium capitalize transition',
                  view === v
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-card text-muted-foreground hover:text-foreground',
                )}
              >
                {v}
              </button>
            ))}
            <ManualBookingModal provider={provider} onCreated={() => void loadBookings()} />
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-4">
          <div className="flex items-center gap-2">
            <Button variant="outline" size="icon" onClick={() => stepCursor(-1)} aria-label="Previous">
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button variant="outline" size="sm" onClick={() => setCursorDate(todayStr())}>
              Today
            </Button>
            <Button variant="outline" size="icon" onClick={() => stepCursor(1)} aria-label="Next">
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
          <p className="font-display text-base text-foreground sm:text-lg">
            {view === 'day' && formatDateHuman(cursorDate)}
            {view === 'week' && `${formatDateHuman(range.from)} – ${formatDateHuman(range.to)}`}
            {view === 'month' && `${MONTH_NAMES[m - 1]} ${y}`}
            {view === 'year' && `${y} Overview`}
          </p>
          <span className="text-xs text-muted-foreground">
            {fetching ? 'Loading…' : `${bookings.length} bookings in view`}
          </span>
        </div>

        {view === 'day' && (
          <div className="space-y-4">
            {(byDate[cursorDate] || []).length === 0 ? (
              <p className="rounded-2xl border border-dashed border-border py-12 text-center text-sm text-muted-foreground">
                No bookings on {formatDateHuman(cursorDate)}.
              </p>
            ) : (
              (byDate[cursorDate] || []).map((b) => (
                <BookingRow
                  key={b.id}
                  booking={b}
                  template={template}
                  onChange={() => void loadBookings()}
                />
              ))
            )}
          </div>
        )}

        {view === 'week' && (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-7">
            {Array.from({ length: 7 }, (_, i) => {
              const d = addDaysToDateStr(range.from, i);
              const list = byDate[d.dateStr] || [];
              return (
                <div
                  key={d.dateStr}
                  className="flex flex-col rounded-2xl border border-border bg-card p-3"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setCursorDate(d.dateStr);
                      setView('day');
                    }}
                    className="flex items-center justify-between border-b border-border pb-2 text-left"
                  >
                    <span className="text-xs font-semibold text-foreground">
                      {d.dayShort} {d.dayNum} {d.monthShort}
                    </span>
                    <Badge variant="secondary" className="text-[10px]">
                      {list.length}
                    </Badge>
                  </button>
                  <div className="mt-2 space-y-1.5">
                    {list.length === 0 ? (
                      <p className="py-4 text-center text-[11px] text-muted-foreground">Free</p>
                    ) : (
                      list.map((b) => (
                        <div
                          key={b.id}
                          onClick={() => {
                            setCursorDate(d.dateStr);
                            setView('day');
                          }}
                          className="cursor-pointer rounded-xl border border-border bg-background p-2 text-xs hover:border-primary/40"
                        >
                          <p className="font-medium text-foreground">
                            {formatTime12(b.start_time)} · {b.customer_name}
                          </p>
                          <p className="truncate text-[11px] text-muted-foreground">
                            {b.service_name}
                          </p>
                          <span
                            className={cn(
                              'mt-1 inline-block rounded px-1.5 py-0.5 text-[10px]',
                              STATUS_BADGE_CLASSES[b.status],
                            )}
                          >
                            {formatStatusLabel(b.status)}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {view === 'month' && (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-7">
            {Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => {
              const dayNum = i + 1;
              const dateKey = `${y}-${String(m).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
              const list = byDate[dateKey] || [];
              return (
                <button
                  key={dateKey}
                  type="button"
                  onClick={() => {
                    setCursorDate(dateKey);
                    setView('day');
                  }}
                  className={cn(
                    'flex flex-col items-start justify-between rounded-2xl border p-3 text-left transition hover:border-primary/50',
                    list.length > 0 ? 'border-primary/30 bg-primary/5' : 'border-border bg-card',
                  )}
                >
                  <div className="flex w-full items-center justify-between">
                    <span className="font-display text-base text-foreground">{dayNum}</span>
                    {list.length > 0 && <Badge className="text-[10px]">{list.length} booked</Badge>}
                  </div>
                  <div className="mt-2 w-full space-y-1">
                    {list.slice(0, 2).map((b) => (
                      <p key={b.id} className="truncate text-[11px] text-muted-foreground">
                        {b.start_time} {b.customer_name}
                      </p>
                    ))}
                    {list.length > 2 && (
                      <p className="text-[10px] font-medium text-primary">+{list.length - 2} more</p>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {view === 'year' && (
          <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {MONTH_NAMES.map((mName, idx) => {
              const prefix = `${y}-${String(idx + 1).padStart(2, '0')}-`;
              const monthBookings = bookings.filter((b) => b.date.startsWith(prefix));
              const activeDays = new Set(monthBookings.map((b) => b.date)).size;
              return (
                <button
                  key={mName}
                  type="button"
                  onClick={() => {
                    setCursorDate(`${prefix}01`);
                    setView('month');
                  }}
                  className="rounded-2xl border border-border bg-card p-4 text-left transition hover:border-primary/40"
                >
                  <div className="flex items-center justify-between">
                    <p className="font-display text-base text-foreground">{mName}</p>
                    <Badge variant="outline">{monthBookings.length} bookings</Badge>
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {activeDays} active {activeDays === 1 ? 'day' : 'days'} with appointments
                  </p>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
