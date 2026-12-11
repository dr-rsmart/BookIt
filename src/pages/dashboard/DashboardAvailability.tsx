/**
 * Provider Dashboard Availability & Slot Generator (`tF` and `eF` in Base44)
 * --------------------------------------------------------------------------
 * Bulk-create bookable time slots by professional, service, date, time range,
 * slot duration (15/30/45/60/90/120 min), and weekly repeat (1/2/4/8 weeks).
 */

import { useState, useEffect, useMemo, useCallback } from 'react';
import { Navigate } from 'react-router-dom';
import { CalendarPlus, Loader2, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  professionalsApi,
  servicesApi,
  slotsApi,
  type ProfessionalRecord,
  type ServiceRecord,
  type SlotRecord,
} from '../../services/api';
import { useMyProvider } from '../../hooks/useMyProvider';
import { useSSE } from '../../hooks/useSSE';
import DashboardSubNav from '../../components/dashboard/DashboardSubNav';
import VenueEventsPanel from '../../components/dashboard/VenueEventsPanel';
import { Button, Input, Select, Label, ConfirmDialog, Spinner } from '../../components/ui';
import {
  cn,
  todayStr,
  addDaysToDateStr,
  timeToMinutes,
  minutesToTime,
  formatDateHuman,
  formatTime12,
  resolveBusinessTemplate,
  isSlotExpiredByCutoff,
  type CategoryTemplateSpec,
} from '../../lib/utils';

const SLOT_LENGTHS = [15, 30, 45, 60, 90, 120];

function SlotGenerator({
  providerId,
  defaultCutoffMinutes = 15,
  team,
  services,
  template,
  onCreated,
}: {
  providerId: string;
  defaultCutoffMinutes?: number;
  team: ProfessionalRecord[];
  services: ServiceRecord[];
  template: CategoryTemplateSpec;
  onCreated: (cutoffMinutes?: number) => void;
}) {
  const [professionalId, setProfessionalId] = useState('');
  const [serviceId, setServiceId] = useState('any');
  const [date, setDate] = useState(() => todayStr());
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('13:00');
  const [slotLength, setSlotLength] = useState('30');
  const [repeatWeeks, setRepeatWeeks] = useState('1');
  const [cutoffMinutes, setCutoffMinutes] = useState(() => String(defaultCutoffMinutes ?? 15));
  const [capacity, setCapacity] = useState('1');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState('');

  // Auto-select first professional if not set
  useEffect(() => {
    if (!professionalId && team.length > 0) {
      setProfessionalId(team[0].id);
    }
  }, [team, professionalId]);

  const isRestaurant = template.id === 'Restaurants & Cafes';

  // Restaurants open seats for the whole restaurant (pooled), so section choice is hidden
  // (the first section record holds the pool) and the seat default is restaurant-sized.
  useEffect(() => {
    if (isRestaurant) setCapacity((prev) => (prev === '1' ? '40' : prev));
  }, [isRestaurant]);

  return (
    <div className="rounded-3xl border border-border bg-card p-5 sm:p-6">
      <h2 className="font-display text-lg text-foreground">
        {isRestaurant ? 'Open reservation times' : 'Open up time slots'}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {isRestaurant
          ? 'Choose a time range and the total seats for the whole restaurant at each time.'
          : `Choose a ${template.terminology.teamSingular.toLowerCase()} and a time range — we’ll split it into bookable slots.`}
      </p>

      <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <div className={isRestaurant ? 'hidden' : undefined}>
          <Label htmlFor="slot-pro">{template.terminology.teamSingular}</Label>
          <Select
            id="slot-pro"
            value={professionalId}
            onChange={(e) => setProfessionalId(e.target.value)}
            className="mt-2"
          >
            <option value="">Choose a {template.terminology.teamSingular.toLowerCase()}</option>
            {team.map((pro) => (
              <option key={pro.id} value={pro.id}>
                {pro.name}
              </option>
            ))}
          </Select>
        </div>

        <div className={isRestaurant ? 'hidden' : undefined}>
          <Label htmlFor="slot-service">{template.terminology.serviceSingular}</Label>
          <Select
            id="slot-service"
            value={serviceId}
            onChange={(e) => {
              const val = e.target.value;
              setServiceId(val);
              const svc = services.find((s) => s.id === val);
              if (svc?.duration_minutes && SLOT_LENGTHS.includes(Number(svc.duration_minutes))) {
                setSlotLength(String(svc.duration_minutes));
              }
              if (svc?.kind === 'group') {
                setCapacity(String(svc.capacity ?? 1));
              }
            }}
            className="mt-2"
          >
            <option value="any">Any {template.terminology.serviceSingular.toLowerCase()}</option>
            {services.map((svc) => (
              <option key={svc.id} value={svc.id}>
                {svc.name}
              </option>
            ))}
          </Select>
        </div>

        <div>
          <Label htmlFor="slot-date">Date</Label>
          <Input
            id="slot-date"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="mt-2"
          />
        </div>

        <div>
          <Label htmlFor="slot-start">From</Label>
          <Input
            id="slot-start"
            type="time"
            value={startTime}
            onChange={(e) => setStartTime(e.target.value)}
            className="mt-2"
          />
        </div>

        <div>
          <Label htmlFor="slot-end">To</Label>
          <Input
            id="slot-end"
            type="time"
            value={endTime}
            onChange={(e) => setEndTime(e.target.value)}
            className="mt-2"
          />
        </div>

        <div>
          <Label htmlFor="slot-length">Slot length</Label>
          <Select
            id="slot-length"
            value={slotLength}
            onChange={(e) => setSlotLength(e.target.value)}
            className="mt-2"
          >
            {SLOT_LENGTHS.map((len) => (
              <option key={len} value={String(len)}>
                {len} minutes
              </option>
            ))}
          </Select>
        </div>

        <div>
          <Label htmlFor="slot-repeat">Repeat weekly</Label>
          <Select
            id="slot-repeat"
            value={repeatWeeks}
            onChange={(e) => setRepeatWeeks(e.target.value)}
            className="mt-2"
          >
            {['1', '2', '4', '8'].map((w) => (
              <option key={w} value={w}>
                {w === '1' ? 'Just this day' : `${w} weeks`}
              </option>
            ))}
          </Select>
        </div>

        <div className="sm:col-span-2">
          <Label htmlFor="slot-cutoff">Disappear before start (minutes)</Label>
          <Input
            id="slot-cutoff"
            type="number"
            min="0"
            max="1440"
            value={cutoffMinutes}
            onChange={(e) => setCutoffMinutes(e.target.value)}
            placeholder="e.g. 15"
            className="mt-2"
          />
          <p className="mt-1 text-xs text-muted-foreground">
            Open availability automatically falls away this many minutes before the slot starts
            (e.g. 15 min means a 09:30 slot disappears at 09:16).
          </p>
        </div>

        <div>
          <Label htmlFor="slot-capacity">
            {template.id === 'Restaurants & Cafes' ? 'Seats at each time' : 'Places per slot'}
          </Label>
          <Input
            id="slot-capacity"
            type="number"
            min="1"
            max="1000"
            value={capacity}
            onChange={(e) => setCapacity(e.target.value)}
            className="mt-2"
          />
          <p className="mt-1 text-xs text-muted-foreground">
            {template.id === 'Restaurants & Cafes'
              ? 'Total seat capacity for each reservation time. Bookings reduce seats by party size.'
              : 'Use more than 1 for group classes with limited places. 1 = exclusive booking.'}
          </p>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Button
          className="w-full rounded-full sm:w-auto"
          disabled={submitting || team.length === 0}
          onClick={async () => {
            if (!professionalId) {
              setMessage('Choose who these slots belong to.');
              return;
            }
            if (timeToMinutes(startTime) >= timeToMinutes(endTime)) {
              setMessage('The end time needs to be after the start time.');
              return;
            }
            const parsedCutoff = Math.max(
              0,
              Math.min(1440, Math.round(Number(cutoffMinutes === '' ? 15 : cutoffMinutes) || 0)),
            );
            const parsedCapacity = Math.max(1, Math.min(1000, Math.round(Number(capacity) || 1)));
            setMessage('');
            setSubmitting(true);

            const stepMin = Number(slotLength);
            const items: Array<{
              provider_id: string;
              professional_id: string;
              service_id?: string;
              date: string;
              start_time: string;
              end_time: string;
              cutoff_minutes: number;
              capacity: number;
              status: string;
            }> = [];

            for (let w = 0; w < Number(repeatWeeks); w += 1) {
              const targetDate = addDaysToDateStr(date, w * 7).dateStr;
              for (
                let cursor = timeToMinutes(startTime);
                cursor + stepMin <= timeToMinutes(endTime);
                cursor += stepMin
              ) {
                items.push({
                  provider_id: providerId,
                  professional_id: professionalId,
                  ...(serviceId === 'any' ? {} : { service_id: serviceId }),
                  date: targetDate,
                  start_time: minutesToTime(cursor),
                  end_time: minutesToTime(cursor + stepMin),
                  cutoff_minutes: parsedCutoff,
                  capacity: parsedCapacity,
                  status: 'open',
                });
              }
            }

            try {
              await slotsApi.bulkCreate(items);
              const msg = `${items.length} slot${items.length === 1 ? '' : 's'} added (${parsedCutoff}m cutoff).`;
              setMessage(msg);
              toast.success(msg);
              onCreated(parsedCutoff);
            } catch (err: any) {
              toast.error(err.message || 'Could not create slots');
            } finally {
              setSubmitting(false);
            }
          }}
        >
          {submitting ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <CalendarPlus className="mr-2 h-4 w-4" />
          )}
          Add slots
        </Button>

        {team.length === 0 && (
          <span className="text-sm text-muted-foreground">
            Add a {template.terminology.teamSingular.toLowerCase()} first (Team page).
          </span>
        )}
        {message && <span className="text-sm text-muted-foreground">{message}</span>}
      </div>
    </div>
  );
}

export default function DashboardAvailability() {
  const { provider, setProvider, loading } = useMyProvider();
  const [team, setTeam] = useState<ProfessionalRecord[]>([]);
  const [services, setServices] = useState<ServiceRecord[]>([]);
  const [slots, setSlots] = useState<SlotRecord[]>([]);
  const [nowTick, setNowTick] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => {
      setNowTick(new Date());
    }, 30_000);
    return () => clearInterval(timer);
  }, []);

  const loadAll = useCallback(async (providerId: string) => {
    const [proRes, svcRes, slotRes] = await Promise.all([
      professionalsApi.list({ provider_id: providerId, limit: 100 }),
      servicesApi.list({ provider_id: providerId, active: true, limit: 100 }),
      slotsApi.list({ provider_id: providerId, date_gte: todayStr(), limit: 300 }),
    ]);
    setTeam(proRes.items);
    setServices(svcRes.items);
    setSlots(
      [...slotRes.items].sort((a, b) =>
        `${a.date} ${a.start_time}`.localeCompare(`${b.date} ${b.start_time}`),
      ),
    );
  }, []);

  useEffect(() => {
    if (provider) void loadAll(provider.id);
  }, [provider, loadAll]);

  useSSE(
    [
      'slot:created',
      'slot:updated',
      'slot:deleted',
      'slots:bulk_created',
      'booking:created',
      'booking:updated',
    ],
    () => {
      if (provider) void loadAll(provider.id);
    },
  );

  const visibleSlots = useMemo(
    () =>
      slots.filter(
        (slot) =>
          !(
            slot.status === 'open' &&
            isSlotExpiredByCutoff(
              slot.date,
              slot.start_time,
              slot.cutoff_minutes ?? provider?.slot_cutoff_minutes,
              nowTick,
            )
          ),
      ),
    [slots, provider?.slot_cutoff_minutes, nowTick],
  );

  const groupedByDate = useMemo(
    () =>
      visibleSlots.reduce<Record<string, SlotRecord[]>>((acc, slot) => {
        acc[slot.date] = acc[slot.date] || [];
        acc[slot.date].push(slot);
        return acc;
      }, {}),
    [visibleSlots],
  );

  if (loading) {
    return (
      <div className="flex justify-center py-24">
        <Spinner className="h-6 w-6" />
      </div>
    );
  }

  if (!provider) return <Navigate to="/dashboard" replace />;

  const refresh = (nextCutoff?: number) => {
    if (typeof nextCutoff === 'number') {
      setProvider({ ...provider, slot_cutoff_minutes: nextCutoff });
    }
    void loadAll(provider.id);
  };
  const proName = (proId: string) => team.find((p) => p.id === proId)?.name || 'Unassigned';
  const template = resolveBusinessTemplate(provider);

  return (
    <div>
      <DashboardSubNav />
      <div className="mx-auto w-full max-w-4xl space-y-8 px-4 py-8 sm:px-5 sm:py-10">
        <div>
          <h1 className="font-display text-2xl text-foreground sm:text-3xl">Availability</h1>
          <p className="mt-2 text-sm text-muted-foreground sm:text-base">
            Assign your {template.terminology.teamPlural.toLowerCase()} to open slots —{' '}
            {template.terminology.customerPlural.toLowerCase()} can only book what’s open here.
          </p>
        </div>

        <SlotGenerator
          providerId={provider.id}
          defaultCutoffMinutes={provider.slot_cutoff_minutes ?? 15}
          team={team}
          services={services}
          template={template}
          onCreated={refresh}
        />

        {template.id === 'Sport Facilities' && (
          <VenueEventsPanel providerId={provider.id} courts={team} />
        )}

        <section>
          <div className="flex items-end justify-between gap-4">
            <h2 className="font-display text-xl text-foreground">Upcoming slots</h2>
            <p className="text-sm text-muted-foreground">{visibleSlots.length} shown</p>
          </div>

          {visibleSlots.length === 0 ? (
            <p className="mt-4 rounded-2xl border border-dashed border-border px-4 py-12 text-center text-sm text-muted-foreground">
              No slots yet. Add some above and they’ll appear here straight away.
            </p>
          ) : (
            <div className="mt-4 space-y-6">
              {Object.entries(groupedByDate).map(([dateKey, daySlots]) => (
                <div key={dateKey}>
                  <p className="text-sm font-medium text-foreground">
                    {formatDateHuman(dateKey)}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {daySlots.map((slot) => (
                      <div
                        key={slot.id}
                        className={cn(
                          'flex items-center gap-2 rounded-xl border px-3 py-2 text-sm',
                          slot.status === 'open' && 'border-border bg-card',
                          slot.status === 'booked' &&
                            'border-primary/30 bg-primary/5 text-primary',
                          slot.status === 'blocked' &&
                            'border-border bg-muted text-muted-foreground',
                        )}
                      >
                        <span className="font-medium text-foreground">
                          {formatTime12(slot.start_time)}
                        </span>
                        <span className="text-muted-foreground">
                          {proName(slot.professional_id)} · {slot.status}
                          {(slot.capacity ?? 1) > 1
                            ? ' · ' + (slot.seats_booked ?? 0) + '/' + slot.capacity + ' filled'
                            : ''}
                          {slot.status === 'open' && (slot.cutoff_minutes ?? 0) > 0
                            ? ` · ${slot.cutoff_minutes}m cutoff`
                            : ''}
                        </span>
                        {slot.status !== 'booked' && (
                          <ConfirmDialog
                            title="Remove this slot?"
                            description="It disappears from your public page."
                            confirmLabel="Remove"
                            onConfirm={async () => {
                              await slotsApi.delete(slot.id);
                              refresh();
                            }}
                            trigger={
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6"
                                aria-label="Remove slot"
                              >
                                <X className="h-3.5 w-3.5 text-muted-foreground" />
                              </Button>
                            }
                          />
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
