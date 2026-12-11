/**
 * Venue Events Panel — tournaments & open play (Sport Facilities requirement).
 * Owner publishes events with date, time, court(s) and limited places;
 * event courts are blocked from ordinary hire while the event runs.
 */
import { useState, useEffect, useCallback } from 'react';
import { CalendarPlus, Loader2, Trophy } from 'lucide-react';
import { toast } from 'sonner';
import { venueEventsApi, type ProfessionalRecord, type VenueEventRecord } from '../../services/api';
import { Button, Input, Label } from '../ui';
import { cn, todayStr, formatDateHuman, formatTime12 } from '../../lib/utils';

export default function VenueEventsPanel({
  providerId,
  courts,
}: {
  providerId: string;
  courts: ProfessionalRecord[];
}) {
  const [events, setEvents] = useState<VenueEventRecord[]>([]);
  const [name, setName] = useState('');
  const [date, setDate] = useState(() => todayStr());
  const [startTime, setStartTime] = useState('18:00');
  const [endTime, setEndTime] = useState('21:00');
  const [capacity, setCapacity] = useState('20');
  const [price, setPrice] = useState('');
  const [courtIds, setCourtIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    venueEventsApi.list(providerId).then((r) => setEvents(r.items)).catch(() => setEvents([]));
  }, [providerId]);

  useEffect(() => {
    load();
  }, [load]);

  const toggleCourt = (id: string) =>
    setCourtIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  return (
    <div className="rounded-3xl border border-border bg-card p-5 sm:p-6">
      <div className="flex items-center gap-2">
        <Trophy className="h-4 w-4 text-primary" />
        <h2 className="font-display text-lg text-foreground">Events & open play</h2>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        Publish a tournament or open-play night with limited places. One sign-up per account;
        the chosen courts are blocked from ordinary hire while the event runs.
      </p>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <Label htmlFor="ev-name">Event name</Label>
          <Input id="ev-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Friday open play" className="mt-1.5" />
        </div>
        <div>
          <Label htmlFor="ev-date">Date</Label>
          <Input id="ev-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="mt-1.5" />
        </div>
        <div>
          <Label htmlFor="ev-cap">Places</Label>
          <Input id="ev-cap" type="number" min="1" max="1000" value={capacity} onChange={(e) => setCapacity(e.target.value)} className="mt-1.5" />
        </div>
        <div>
          <Label htmlFor="ev-start">From</Label>
          <Input id="ev-start" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} className="mt-1.5" />
        </div>
        <div>
          <Label htmlFor="ev-end">To</Label>
          <Input id="ev-end" type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} className="mt-1.5" />
        </div>
        <div>
          <Label htmlFor="ev-price">Price per place (ZAR, optional)</Label>
          <Input id="ev-price" type="number" min="0" value={price} onChange={(e) => setPrice(e.target.value)} className="mt-1.5" />
        </div>
      </div>

      {courts.length > 0 && (
        <div className="mt-3">
          <Label>Courts used (blocked from hire during the event)</Label>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {courts.map((ct) => (
              <button
                key={ct.id}
                type="button"
                onClick={() => toggleCourt(ct.id)}
                className={cn(
                  'rounded-full border px-3.5 py-1.5 text-xs font-medium transition',
                  courtIds.includes(ct.id)
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border text-muted-foreground hover:text-foreground',
                )}
              >
                {ct.name}
              </button>
            ))}
          </div>
        </div>
      )}

      <Button
        className="mt-4 rounded-full"
        disabled={saving || !name.trim()}
        onClick={async () => {
          setSaving(true);
          try {
            await venueEventsApi.create({
              provider_id: providerId,
              name: name.trim(),
              date,
              start_time: startTime,
              end_time: endTime,
              capacity: Math.max(1, Number(capacity) || 20),
              price: price === '' ? null : Number(price),
              court_ids: courtIds,
              court_labels: courts.filter((ct) => courtIds.includes(ct.id)).map((ct) => ct.name),
            });
            toast.success('Event published.');
            setName('');
            setCourtIds([]);
            load();
          } catch (err: any) {
            toast.error(err?.message || 'Could not publish event');
          } finally {
            setSaving(false);
          }
        }}
      >
        {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CalendarPlus className="mr-2 h-4 w-4" />}
        Publish event
      </Button>

      {events.length > 0 && (
        <div className="mt-5 space-y-2">
          {events.map((ev) => (
            <div key={ev.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border px-4 py-3 text-sm">
              <div>
                <p className="font-medium text-foreground">{ev.name}</p>
                <p className="text-xs text-muted-foreground">
                  {formatDateHuman(ev.date)} · {formatTime12(ev.start_time)}–{formatTime12(ev.end_time)}
                  {ev.court_labels.length > 0 ? ' · ' + ev.court_labels.join(', ') : ''}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-xs font-medium text-foreground">
                  {ev.capacity - ev.places_left}/{ev.capacity} places filled
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className="rounded-full"
                  onClick={async () => {
                    await venueEventsApi.update(ev.id, { status: 'cancelled' });
                    toast.success('Event cancelled — courts released.');
                    load();
                  }}
                >
                  Cancel event
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
