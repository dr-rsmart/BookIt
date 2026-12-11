/**
 * 4-Step Appointment Booking Wizard (`nE`, `ZT`, `QT`, `$T` in Base44)
 * --------------------------------------------------------------------
 * Step 1: Service
 * Step 2: Professional ("Any available professional" or specific)
 * Step 3: Time (14-day date strip + open time slots grid)
 * Step 4: Confirm (Customer details + atomic booking creation -> Confirmation screen)
 */

import { useState, useEffect, useMemo, useCallback, useRef, type ReactNode } from 'react';
import { Link, Navigate, useParams, useSearchParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, Check, Loader2, HeartPulse, Banknote } from 'lucide-react';
import { toast } from 'sonner';
import {
  providersApi,
  servicesApi,
  professionalsApi,
  slotsApi,
  bookingsApi,
  authApi,
  newIdempotencyKey,
  venueEventsApi,
  type VenueEventRecord,
  type CurrentUser,
  type ProviderRecord,
  type ServiceRecord,
  type ProfessionalRecord,
  type SlotRecord,
  type BookingRecord,
} from '../services/api';
import { useAuth } from '../context/AuthContext';
import { Button, Input, Textarea, Label, Skeleton, BookItIcon } from '../components/ui';
import {
  cn,
  todayStr,
  addDaysToDateStr,
  formatDuration,
  formatZAR,
  formatDateHuman,
  formatTime12,
  resolveBusinessTemplate,
  formatBookingMetadataBadges,
  isSlotExpiredByCutoff,
} from '../lib/utils';
import { useSSE } from '../hooks/useSSE';
import CategoryBookingIntake from '../components/booking/CategoryBookingIntake';
import type { BookingMetadata } from '../../contracts';

function SelectableCard({
  selected,
  onClick,
  title,
  subtitle,
  meta,
  trailing,
}: {
  selected: boolean;
  onClick: () => void;
  title: string;
  subtitle?: string;
  meta?: string;
  trailing?: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-start gap-4 rounded-2xl border p-4 text-left transition',
        selected
          ? 'border-primary bg-primary/5 shadow-[0_14px_36px_-30px_rgba(225,0,100,0.65)]'
          : 'border-border bg-card hover:border-primary/40',
      )}
    >
      <div className="flex-1">
        <div className="flex items-center gap-2">
          <p className="font-medium text-foreground">{title}</p>
          {selected && <Check className="h-4 w-4 text-primary" />}
        </div>
        {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
        {meta && (
          <p className="mt-2 text-xs uppercase tracking-wide text-muted-foreground">{meta}</p>
        )}
      </div>
      {trailing}
    </button>
  );
}

function StepPills({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol
      className={cn(
        'grid gap-1.5 sm:flex sm:flex-wrap sm:items-center sm:gap-2',
        steps.length === 3 ? 'grid-cols-3' : 'grid-cols-4',
      )}
    >
      {steps.map((step, idx) => (
        <li
          key={step}
          className={cn(
            'flex items-center justify-center gap-1.5 rounded-full px-2 py-1.5 text-[11px] transition-colors sm:justify-start sm:gap-2 sm:px-3.5 sm:text-xs',
            idx === current && 'bg-primary font-medium text-primary-foreground',
            idx < current && 'bg-secondary text-secondary-foreground',
            idx > current && 'bg-secondary/40 text-muted-foreground sm:bg-transparent',
          )}
        >
          <span className="font-semibold">{idx + 1}</span>
          <span className="truncate">{step}</span>
        </li>
      ))}
    </ol>
  );
}

function DateAndSlotPicker({
  selectedDate,
  onSelectDate,
  slots,
  selectedSlot,
  onSelectSlot,
  loading,
  professionalNameFor,
  onJoinWaitlist,
  seatsInfo = false,
  daySummary = null,
}: {
  selectedDate: string;
  onSelectDate: (date: string) => void;
  slots: SlotRecord[];
  selectedSlot: SlotRecord | null;
  onSelectSlot: (slot: SlotRecord) => void;
  loading: boolean;
  professionalNameFor: ((proId: string) => string) | null;
  onJoinWaitlist?: () => void;
  seatsInfo?: boolean;
  daySummary?: string | null;
}) {
  const baseDate = useMemo(() => todayStr(), []);
  const days = useMemo(
    () => Array.from({ length: 14 }, (_, idx) => addDaysToDateStr(baseDate, idx)),
    [baseDate],
  );

  return (
    <div className="space-y-5">
      <div className="no-scrollbar -mx-1 flex snap-x snap-mandatory gap-2 overflow-x-auto px-1 pb-1">
        {days.map((d) => (
          <button
            key={d.dateStr}
            type="button"
            onClick={() => onSelectDate(d.dateStr)}
            className={cn(
              'flex min-w-[70px] shrink-0 snap-start flex-col items-center rounded-2xl border px-3 py-2.5 transition active:scale-[0.97]',
              d.dateStr === selectedDate
                ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                : 'border-border bg-card hover:border-primary/40',
            )}
          >
            <span className="text-xs uppercase tracking-wide opacity-70">{d.dayShort}</span>
            <span className="font-display text-lg leading-tight">{d.dayNum}</span>
            <span className="text-[11px] opacity-70">{d.monthShort}</span>
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Checking open slots…
        </div>
      ) : slots.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border px-4 py-6 text-center">
          <p className="text-sm text-muted-foreground">No open slots on this day. Try another date.</p>
          {onJoinWaitlist && (
            <Button variant="outline" size="sm" className="mt-3 rounded-full" onClick={onJoinWaitlist}>
              Notify me when a slot opens
            </Button>
          )}
        </div>
      ) : daySummary ? (
        <div className="rounded-2xl border border-border bg-card px-4 py-5 text-sm text-foreground">
          {daySummary}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4">
          {slots.map((slot) => (
            <button
              key={slot.id}
              type="button"
              onClick={() => onSelectSlot(slot)}
              className={cn(
                'rounded-xl border px-3 py-3 text-sm transition active:scale-[0.98] sm:py-2.5',
                selectedSlot?.id === slot.id
                  ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                  : 'border-border bg-card hover:border-primary/40',
              )}
            >
              {formatTime12(slot.start_time)}
              {(slot.capacity ?? 1) > 1 && (
                <span className="mt-0.5 block text-[11px] opacity-70">
                  {Math.max(0, (slot.capacity ?? 1) - (slot.seats_booked ?? 0))}/{slot.capacity}{' '}
                  {seatsInfo ? 'seats' : 'places'} left
                </span>
              )}
              {professionalNameFor && (
                <span className="mt-0.5 block truncate text-[11px] opacity-70">
                  {professionalNameFor(slot.professional_id)}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function GuestCheckout({
  defaultName,
  defaultPhone,
  onVerified,
  onFallback,
}: {
  defaultName: string;
  defaultPhone: string;
  onVerified: (user: CurrentUser, token: string, name: string, phone: string) => void;
  onFallback: () => void;
}) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState(defaultName);
  const [phone, setPhone] = useState(defaultPhone);
  const [code, setCode] = useState('');
  const [stage, setStage] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const sendCode = async () => {
    if (!email.trim()) return;
    setBusy(true);
    setError('');
    try {
      await authApi.sendOtp(email.trim().toLowerCase());
      setStage('code');
    } catch (err: any) {
      if (err?.status === 503) {
        onFallback();
        return;
      }
      setError(err?.message || 'Could not send the code');
    } finally {
      setBusy(false);
    }
  };

  const verifyCode = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await authApi.verifyOtp(email.trim().toLowerCase(), code.trim());
      onVerified(res.user, res.token, name.trim(), phone.trim());
    } catch (err: any) {
      setError(err?.message || 'Could not verify the code');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 rounded-2xl border border-primary/25 bg-primary/5 p-5">
      <p className="text-sm text-foreground">
        {stage === 'email'
          ? "Enter your email to confirm — we'll send a 6-digit code. No password needed."
          : `Enter the 6-digit code sent to ${email.trim().toLowerCase()}.`}
      </p>
      {error && (
        <p className="rounded-xl bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>
      )}
      {stage === 'email' ? (
        <>
          <div>
            <Label htmlFor="guest-email">Email</Label>
            <Input
              id="guest-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="mt-2"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="guest-name">Your name (optional)</Label>
              <Input
                id="guest-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-2"
              />
            </div>
            <div>
              <Label htmlFor="guest-phone">Phone (optional)</Label>
              <Input
                id="guest-phone"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="So the business can reach you"
                className="mt-2"
              />
            </div>
          </div>
          <Button
            className="w-full rounded-full"
            disabled={busy || !email.trim()}
            onClick={() => void sendCode()}
          >
            {busy ? 'Sending code…' : 'Email me a code & confirm'}
          </Button>
        </>
      ) : (
        <>
          <div>
            <Label htmlFor="guest-code">Verification code</Label>
            <Input
              id="guest-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              placeholder="123456"
              className="mt-2 tracking-[0.4em]"
            />
          </div>
          <Button
            className="w-full rounded-full"
            disabled={busy || code.length !== 6}
            onClick={() => void verifyCode()}
          >
            {busy ? 'Confirming…' : 'Verify & book'}
          </Button>
          <button
            type="button"
            className="text-xs text-muted-foreground underline"
            onClick={() => {
              setStage('email');
              setCode('');
              setError('');
            }}
          >
            Use a different email
          </button>
        </>
      )}
    </div>
  );
}

export default function BookAppointment() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user, isAuthenticated, isBusinessUser, navigateToLogin, adoptSession } = useAuth();

  if (isBusinessUser) {
    return <Navigate to="/dashboard" replace />;
  }

  const [provider, setProvider] = useState<ProviderRecord | null>(null);
  const [services, setServices] = useState<ServiceRecord[]>([]);
  const [professionals, setProfessionals] = useState<ProfessionalRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [step, setStep] = useState(0);
  const [selectedServiceId, setSelectedServiceId] = useState('');
  const [selectedProfessionalId, setSelectedProfessionalId] = useState('');
  const [selectedDate, setSelectedDate] = useState(() => todayStr());
  const [slots, setSlots] = useState<SlotRecord[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState<SlotRecord | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<VenueEventRecord | null>(null);
  const [venueEvents, setVenueEvents] = useState<VenueEventRecord[]>([]);
  const [dayCapacity, setDayCapacity] = useState<{
    booked: number;
    limit: number;
    available: number | null;
    drop_off_start: string;
    drop_off_end: string;
  } | null>(null);
  const [nowTick, setNowTick] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => {
      setNowTick(new Date());
    }, 30_000);
    return () => clearInterval(timer);
  }, []);

  // P1: idempotency key minted once per booking intent; selecting a different
  // slot is a new intent. Retries of the SAME intent reuse the key (server replays).
  const idempotencyKeyRef = useRef<string>(newIdempotencyKey());
  useEffect(() => {
    idempotencyKeyRef.current = newIdempotencyKey();
  }, [selectedSlot?.id]);

  const [customerDetails, setCustomerDetails] = useState({
    name: '',
    phone: '',
    notes: '',
  });
  const [bookingMetadata, setBookingMetadata] = useState<BookingMetadata>({});
  const [submitting, setSubmitting] = useState(false);
  const [confirmedBooking, setConfirmedBooking] = useState<BookingRecord | null>(null);

  useEffect(() => {
    if (!id) return;
    (async () => {
      try {
        const [p, s, pro] = await Promise.all([
          providersApi.get(id),
          servicesApi.list({ provider_id: id, active: true, limit: 50 }),
          professionalsApi.list({ provider_id: id, active: true, limit: 50 }),
        ]);
        setProvider(p);
        setServices(s.items);
        setProfessionals(pro.items);
        if (resolveBusinessTemplate(p).id === 'Sport Facilities') {
          venueEventsApi
            .list(id)
            .then((r) => setVenueEvents(r.items))
            .catch(() => setVenueEvents([]));
        }
      } catch {
        setProvider(null);
      } finally {
        setLoading(false);
      }
    })();
  }, [id]);

  // Preselect service from ?service= query param
  useEffect(() => {
    const svcParam = searchParams.get('service');
    if (svcParam && services.some((s) => s.id === svcParam)) {
      setSelectedServiceId(svcParam);
      setStep((prev) => (prev === 0 ? 1 : prev));
    }
  }, [services, searchParams]);

  // P2: ?slot= deep link (Next-available CTA) — jump straight to Confirm with
  // the suggested slot's service/professional/date preselected.
  const slotParamAppliedRef = useRef(false);
  useEffect(() => {
    const slotParam = searchParams.get('slot');
    if (!slotParam || !provider || loading || slotParamAppliedRef.current) return;
    slotParamAppliedRef.current = true;
    (async () => {
      try {
        const res = await slotsApi.list({
          provider_id: provider.id,
          date_gte: todayStr(),
          status: 'open',
          limit: 300,
        });
        const target = res.items.find((s) => s.id === slotParam);
        if (!target) {
          toast.info('That time slot is no longer available — please pick another.');
          setStep(2);
          return;
        }
        if (target.service_id) setSelectedServiceId(target.service_id);
        setSelectedProfessionalId(target.professional_id);
        setSelectedDate(target.date);
        setSelectedSlot(target);
        setStep(3);
      } catch {
        // fall back to the normal wizard flow
      }
    })();
  }, [provider, loading, searchParams]);

  // Populate customer name/phone from signed-in user
  useEffect(() => {
    if (user) {
      setCustomerDetails((prev) => ({
        ...prev,
        name: prev.name || user.fullName || '',
        phone: prev.phone || user.phone || '',
      }));
    }
  }, [user]);

  // Service length (exclusive bookings) and party size (restaurants) drive which
  // start times are offered: only starts where the whole booking fits.
  const chosenServiceMinutes = useMemo(() => {
    const svc = services.find((s) => s.id === selectedServiceId);
    return svc && svc.kind !== 'group' ? Number(svc.duration_minutes) || 0 : 0;
  }, [services, selectedServiceId]);
  const partySizeForSeats = Number(bookingMetadata.party_size) || 0;

  // Fetch open slots for selected date
  const loadSlots = useCallback(async () => {
    if (!provider || !selectedDate) return;
    setLoadingSlots(true);
    try {
      const res = await slotsApi.list({
        provider_id: provider.id,
        date: selectedDate,
        status: 'open',
        limit: 200,
        ...(chosenServiceMinutes > 0 ? { service_minutes: chosenServiceMinutes } : {}),
        ...(partySizeForSeats > 0 ? { party_size: partySizeForSeats } : {}),
      });
      setSlots(res.items);
      // If currently selected slot is no longer open, reset and inform user.
      // Restaurants keep the selection when only the party size no longer fits
      // (an inline seat warning is shown instead).
      setSelectedSlot((prev) => {
        if (!prev) return null;
        const stillOpen = res.items.some((item) => item.id === prev.id);
        if (!stillOpen && partySizeForSeats > 0) return prev;
        if (!stillOpen) {
          toast.info('The time slot you had selected was just booked. Please pick another slot.');
          return null;
        }
        return prev;
      });
    } finally {
      setLoadingSlots(false);
    }
  }, [provider, selectedDate, chosenServiceMinutes, partySizeForSeats]);

  useEffect(() => {
    void loadSlots();
  }, [loadSlots]);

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
      void loadSlots();
    },
  );

  const selectedService = useMemo(
    () => services.find((s) => s.id === selectedServiceId) || null,
    [services, selectedServiceId],
  );

  const eligibleProfessionals = useMemo(() => {
    if (!selectedService) return professionals.filter((p) => p.active !== false);
    return professionals.filter((p) => {
      if (p.active === false) return false;
      const proOffersService =
        Array.isArray(p.service_ids) && p.service_ids.includes(selectedService.id);
      const serviceListsPro =
        Array.isArray(selectedService.professional_ids) &&
        selectedService.professional_ids.includes(p.id);
      const proHasNoRestrictions = !p.service_ids || p.service_ids.length === 0;
      const serviceHasNoRestrictions =
        !selectedService.professional_ids || selectedService.professional_ids.length === 0;

      return proOffersService || serviceListsPro || proHasNoRestrictions || serviceHasNoRestrictions;
    });
  }, [professionals, selectedService]);

  const filteredSlots = useMemo(
    () =>
      slots.filter(
        (s) =>
          !(
            (selectedProfessionalId && s.professional_id !== selectedProfessionalId) ||
            (selectedServiceId && s.service_id && s.service_id !== selectedServiceId) ||
            isSlotExpiredByCutoff(
              s.date,
              s.start_time,
              s.cutoff_minutes ?? provider?.slot_cutoff_minutes,
              nowTick,
            )
          ),
      ),
    [slots, selectedProfessionalId, selectedServiceId, provider?.slot_cutoff_minutes, nowTick],
  );

  const isAutomotiveProvider =
    !!provider && resolveBusinessTemplate(provider).id === 'Automotive';

  // Automotive: day-level drop-off capacity + window (no completion time promised).
  useEffect(() => {
    if (!provider || !isAutomotiveProvider || !selectedDate) {
      setDayCapacity(null);
      return;
    }
    providersApi
      .dayCapacity(provider.id, selectedDate)
      .then(setDayCapacity)
      .catch(() => setDayCapacity(null));
  }, [provider, isAutomotiveProvider, selectedDate]);

  // Automotive bookings are by day: auto-select the day's first open drop-off slot.
  useEffect(() => {
    if (isAutomotiveProvider && !selectedSlot && filteredSlots.length > 0) {
      setSelectedSlot(filteredSlots[0]);
    }
  }, [isAutomotiveProvider, filteredSlots, selectedSlot]);

  // P1/P3′: single submit path shared by the signed-in Confirm button and the
  // guest OTP flow (which passes the freshly verified user + details explicitly).
  const submitBooking = useCallback(
    async (asUser?: CurrentUser, details?: { name: string; phone: string }) => {
      const actingUser = asUser ?? user;
      if (!actingUser || !selectedSlot || !provider) return;
      const tpl = resolveBusinessTemplate(provider);
      const cd = details ?? customerDetails;
      // Category requirements enforced client-side too (server is authoritative).
      if (tpl.id === 'Home & Trade Services' && !String(bookingMetadata.service_address || '').trim()) {
        toast.error('Please enter the service address.');
        return;
      }
      if (
        tpl.id === 'Automotive' &&
        (!String(bookingMetadata.vehicle_reg || '').trim() ||
          !String(bookingMetadata.vehicle_vin || '').trim() ||
          !String(bookingMetadata.odometer_km || '').trim() ||
          !String(bookingMetadata.visit_reason || '').trim())
      ) {
        toast.error('Vehicle registration, VIN, mileage and reason for visit are all required.');
        return;
      }
      if (tpl.id === 'Restaurants & Cafes' && !(Number(bookingMetadata.party_size) >= 1)) {
        toast.error('Please enter your party size.');
        return;
      }
      setSubmitting(true);
      try {
        const assignedPro =
          professionals.find((p) => p.id === selectedSlot.professional_id) || null;
        const addonsTotal = Number(bookingMetadata.addons_total || 0);
        const basePrice = selectedService?.price != null ? Number(selectedService.price) : null;
        const totalPrice =
          basePrice != null ? basePrice + addonsTotal : addonsTotal > 0 ? addonsTotal : null;
        const created = await bookingsApi.create(
          {
            provider_id: provider.id,
            provider_name: provider.name,
            service_id: selectedService?.id ?? null,
            service_name: selectedService?.name || tpl.terminology.bookingSingular,
            professional_id: assignedPro?.id ?? null,
            professional_name: assignedPro?.name ?? null,
            slot_id: selectedSlot.id,
            customer_id: actingUser.id,
            customer_name: cd.name || actingUser.fullName || actingUser.email,
            customer_email: actingUser.email,
            customer_phone: cd.phone,
            date: selectedSlot.date,
            start_time: selectedSlot.start_time,
            end_time: selectedSlot.end_time,
            price: totalPrice,
            notes: customerDetails.notes,
            metadata: {
              ...bookingMetadata,
              template_id: tpl.id,
              stage: bookingMetadata.stage || tpl.operationalStages[0],
            },
            status: 'confirmed',
          },
          { idempotencyKey: idempotencyKeyRef.current },
        );
        setConfirmedBooking(created);
      } catch (err: any) {
        if (err?.status === 409) {
          try {
            const na = await slotsApi.nextAvailable({
              provider_id: provider.id,
              service_id: selectedService?.id,
              professional_id: selectedProfessionalId || undefined,
            });
            if (na.slot) {
              if (na.slot.service_id) setSelectedServiceId(na.slot.service_id);
              setSelectedProfessionalId(na.slot.professional_id);
              setSelectedDate(na.slot.date);
              setSelectedSlot(na.slot);
              toast.info('That slot was just taken — we selected the next available time.');
            } else {
              toast.error(err.message || 'Could not complete booking');
              void loadSlots();
            }
          } catch {
            toast.error(err.message || 'Could not complete booking');
            void loadSlots();
          }
        } else {
          toast.error(err.message || 'Could not complete booking');
        }
      } finally {
        setSubmitting(false);
      }
    },
    [
      user,
      selectedSlot,
      provider,
      professionals,
      selectedService,
      bookingMetadata,
      customerDetails,
      loadSlots,
      selectedProfessionalId,
    ],
  );

  // Sport Facilities: event sign-up (one place per account, court blocked for hire).
  const submitEventSignup = useCallback(async () => {
    if (!selectedEvent || !provider) return;
    setSubmitting(true);
    try {
      const res = await venueEventsApi.signup(selectedEvent.id);
      setConfirmedBooking(res.booking);
    } catch (err: any) {
      toast.error(err?.message || 'Could not sign up for this event');
    } finally {
      setSubmitting(false);
    }
  }, [selectedEvent, provider]);

  if (loading) {
    return (
      <div className="mx-auto w-full max-w-3xl space-y-5 px-5 py-10">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-64 rounded-3xl" />
      </div>
    );
  }

  if (!provider) {
    return (
      <div className="mx-auto w-full max-w-3xl px-5 py-24 text-center">
        <h1 className="font-display text-3xl text-foreground">This business isn’t available</h1>
        <Button className="mt-6 rounded-full" onClick={() => navigate('/')}>
          Back to browsing
        </Button>
      </div>
    );
  }

  const template = resolveBusinessTemplate(provider);
  // Category flows: restaurants & sports finish in three steps; others keep four.
  const isRestaurantFlow = template.id === 'Restaurants & Cafes';
  const isSportsFlow = template.id === 'Sport Facilities';
  const flowSteps: Array<'service' | 'professional' | 'time' | 'confirm' | 'review'> =
    isRestaurantFlow
      ? ['time', 'confirm', 'review']
      : isSportsFlow
        ? ['professional', 'time', 'confirm']
        : ['service', 'professional', 'time', 'confirm'];
  const effectiveStep = Math.min(step, flowSteps.length - 1);
  const restaurantSeatsShort =
    isRestaurantFlow &&
    !!selectedSlot &&
    partySizeForSeats > 0 &&
    !loadingSlots &&
    !slots.some((s) => s.id === selectedSlot.id);
  const stepKind = flowSteps[effectiveStep];
  const isFinalStep = effectiveStep === flowSteps.length - 1;
  const addonsTotal = Number(bookingMetadata.addons_total || 0);
  const baseServicePrice = selectedService?.price != null ? Number(selectedService.price) : null;
  const totalEstimatedPrice =
    baseServicePrice != null ? baseServicePrice + addonsTotal : addonsTotal > 0 ? addonsTotal : null;

  if (confirmedBooking) {
    const confirmedBadges = formatBookingMetadataBadges(confirmedBooking.metadata);
    return (
      <div className="mx-auto w-full max-w-2xl px-4 py-10 sm:px-5 sm:py-16">
        <div className="rounded-3xl border border-primary/25 bg-card p-6 text-center sm:p-8">
          <BookItIcon className="mx-auto h-16 w-16" />
          <h1 className="mt-5 font-display text-2xl text-foreground sm:text-3xl">
            {confirmedBooking.status === 'pending'
              ? 'Booking request sent'
              : 'You’re booked in'}
          </h1>
          <p className="mt-2 text-muted-foreground">
            {confirmedBooking.service_name} at {confirmedBooking.provider_name}
          </p>
          {confirmedBooking.status === 'pending' && (
            <p className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-foreground">
              This business manually confirms bookings. You’ll receive a notification as soon as
              your appointment is approved.
            </p>
          )}

          {confirmedBadges.length > 0 && (
            <div className="mt-4 flex flex-wrap justify-center gap-1.5">
              {confirmedBadges.map((b, idx) => (
                <span
                  key={`${b.label}-${idx}`}
                  className={cn(
                    'rounded-full border px-2.5 py-0.5 text-xs font-medium',
                    b.highlight
                      ? 'border-primary/30 bg-primary/10 text-primary'
                      : 'border-border bg-secondary/50 text-muted-foreground',
                  )}
                >
                  {b.label}
                </span>
              ))}
            </div>
          )}

          <dl className="mt-6 space-y-3 rounded-2xl bg-secondary/60 p-4 text-left text-sm sm:mt-8 sm:p-5">
            <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-4">
              <dt className="text-muted-foreground">When</dt>
              <dd className="font-medium text-foreground sm:font-normal">
                {formatDateHuman(confirmedBooking.date)} ·{' '}
                {formatTime12(confirmedBooking.start_time)}–
                {formatTime12(confirmedBooking.end_time)}
              </dd>
            </div>
            <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-4">
              <dt className="text-muted-foreground">{template.terminology.teamSingular}</dt>
              <dd className="font-medium text-foreground sm:font-normal">
                {confirmedBooking.professional_name || 'To be assigned'}
              </dd>
            </div>
            {formatZAR(confirmedBooking.price) && (
              <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-4">
                <dt className="text-muted-foreground">Rate (Pay in person)</dt>
                <dd className="font-medium text-foreground sm:font-normal">
                  {formatZAR(confirmedBooking.price)} · Payable at the venue
                </dd>
              </div>
            )}
          </dl>

          <p className="mt-5 text-sm text-muted-foreground">
            A reminder will appear here in your bookings 24 hours before your appointment. No online
            payment is charged in the app.
          </p>

          <div className="mt-7 flex flex-col justify-center gap-2.5 sm:flex-row sm:flex-wrap sm:gap-3">
            <Button className="w-full rounded-full sm:w-auto" onClick={() => navigate('/my-bookings')}>
              View my bookings
            </Button>
            <Button
              variant="outline"
              className="w-full rounded-full sm:w-auto"
              onClick={() => navigate(`/providers/${provider.id}`)}
            >
              Back to {provider.name}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-5 sm:py-10">
      <Link
        to={`/providers/${provider.id}`}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" /> {provider.name}
      </Link>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 sm:mt-4">
        <h1 className="font-display text-2xl text-foreground sm:text-3xl">
          {template.terminology.bookCtaLabel}
        </h1>
        <span className="rounded-full border border-primary/25 bg-primary/5 px-3 py-1 text-xs font-medium text-primary">
          {template.title}
        </span>
      </div>

      <div className="mt-5 sm:mt-6">
        <StepPills steps={template.wizardSteps} current={effectiveStep} />
      </div>

      {(template.id === 'Healthcare' ||
        provider.category === 'Doctor' ||
        provider.category === 'Dentist') && (
        <div
          role="note"
          className="mt-5 flex items-start gap-2.5 rounded-2xl border border-amber-500/30 bg-amber-500/5 p-3.5 text-xs leading-relaxed text-muted-foreground"
        >
          <HeartPulse className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <p>
            <strong className="text-foreground">Not for medical emergencies:</strong> If you are
            experiencing a medical emergency, call <strong>10177</strong> or <strong>112</strong>{' '}
            immediately. BookIt! facilitates appointment scheduling only and does not provide
            medical advice.
          </p>
        </div>
      )}

      <div className="mt-8 space-y-6">
        {/* Step 0: Select Service */}
        {stepKind === 'service' && (
          <section className="space-y-3">
            {services.length === 0 && (
              <p className="rounded-2xl border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
                This business hasn’t published services yet.
              </p>
            )}
            {services.map((svc) => (
              <SelectableCard
                key={svc.id}
                selected={selectedServiceId === svc.id}
                onClick={() => {
                  setSelectedServiceId(svc.id);
                  setSelectedProfessionalId('');
                  setSelectedSlot(null);
                }}
                title={svc.name}
                subtitle={svc.description}
                meta={`${formatDuration(svc.duration_minutes)}${formatZAR(svc.price) ? ` · ${formatZAR(svc.price)}` : ''}`}
              />
            ))}
            <div className="flex justify-end pt-2">
              <Button
                className="rounded-full"
                disabled={!selectedServiceId}
                onClick={() => setStep(1)}
              >
                Continue
              </Button>
            </div>
          </section>
        )}

        {/* Step 1: Select Professional / Court / Event */}
        {stepKind === 'professional' && (
          <section className="space-y-3">
            {isSportsFlow && venueEvents.length > 0 && (
              <>
                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">
                  Events & open play
                </p>
                {venueEvents.map((ev) => (
                  <SelectableCard
                    key={ev.id}
                    selected={selectedEvent?.id === ev.id}
                    onClick={() => {
                      setSelectedEvent(ev);
                      setSelectedProfessionalId('');
                      setSelectedSlot(null);
                    }}
                    title={ev.name}
                    subtitle={
                      formatDateHuman(ev.date) + ' · ' + formatTime12(ev.start_time) + '–' + formatTime12(ev.end_time) +
                      (ev.court_labels.length > 0 ? ' · ' + ev.court_labels.join(', ') : '')
                    }
                    meta={ev.places_left > 0 ? ev.places_left + ' of ' + ev.capacity + ' places left' : 'Full'}
                  />
                ))}
                <p className="pt-2 text-xs font-semibold uppercase tracking-[0.18em] text-primary">
                  Court hire
                </p>
              </>
            )}
            <SelectableCard
              selected={selectedProfessionalId === ''}
              onClick={() => {
                setSelectedProfessionalId('');
                setSelectedEvent(null);
              }}
              title={`Any available ${template.terminology.teamSingular.toLowerCase()}`}
              subtitle={`We’ll assign the first ${template.terminology.teamSingular.toLowerCase()} free at your chosen time.`}
            />
            {eligibleProfessionals.map((pro) => (
              <SelectableCard
                key={pro.id}
                selected={selectedProfessionalId === pro.id}
                onClick={() => {
                  setSelectedProfessionalId(pro.id);
                  setSelectedEvent(null);
                  setSelectedSlot(null);
                }}
                title={pro.name}
                subtitle={pro.bio}
                meta={pro.title}
              />
            ))}
            <div className="flex justify-between pt-2">
              {effectiveStep > 0 ? (
                <Button variant="ghost" className="rounded-full" onClick={() => setStep(effectiveStep - 1)}>
                  Back
                </Button>
              ) : (
                <span />
              )}
              <Button
                className="rounded-full"
                disabled={isSportsFlow && !!selectedEvent && selectedEvent.places_left <= 0}
                onClick={() => setStep(effectiveStep + 1)}
              >
                Continue
              </Button>
            </div>
          </section>
        )}

        {/* Step 2: Select Date & Time Slot */}
        {stepKind === 'time' && (
          <section className="space-y-6">
            {isSportsFlow && selectedEvent ? (
              <div className="rounded-2xl border border-border bg-card p-5 text-sm">
                <p className="font-medium text-foreground">{selectedEvent.name}</p>
                <p className="mt-1 text-muted-foreground">
                  {formatDateHuman(selectedEvent.date)} · {formatTime12(selectedEvent.start_time)}–
                  {formatTime12(selectedEvent.end_time)}
                </p>
                <p className="mt-1 text-muted-foreground">
                  {selectedEvent.places_left} of {selectedEvent.capacity} places left
                  {selectedEvent.court_labels.length > 0 ? ' · ' + selectedEvent.court_labels.join(', ') : ''}
                </p>
                {selectedEvent.notes && (
                  <p className="mt-2 text-xs text-muted-foreground">{selectedEvent.notes}</p>
                )}
              </div>
            ) : (
            <DateAndSlotPicker
              selectedDate={selectedDate}
              onSelectDate={(d) => {
                setSelectedDate(d);
                setSelectedSlot(null);
              }}
              slots={filteredSlots}
              selectedSlot={selectedSlot}
              onSelectSlot={setSelectedSlot}
              loading={loadingSlots}
              seatsInfo={isRestaurantFlow}
              daySummary={
                isAutomotiveProvider && dayCapacity
                  ? dayCapacity.booked +
                    ' booked' +
                    (dayCapacity.available != null ? ', ' + dayCapacity.available + ' available' : '') +
                    ' · Drop-off ' +
                    formatTime12(dayCapacity.drop_off_start) +
                    '–' +
                    formatTime12(dayCapacity.drop_off_end) +
                    '. No service completion time is promised.'
                  : null
              }
              professionalNameFor={
                selectedProfessionalId || isRestaurantFlow
                  ? null
                  : (proId) =>
                      (professionals.find((p) => p.id === proId)?.name || '').split(' ')[0]
              }
              onJoinWaitlist={async () => {
                if (!provider) return;
                const email = window.prompt('Your email so we can notify you when a slot opens:');
                if (!email || !email.trim()) return;
                try {
                  await bookingsApi.joinWaitlist({
                    provider_id: provider.id,
                    email: email.trim(),
                    date_from: selectedDate,
                    date_to: addDaysToDateStr(selectedDate, 7).dateStr,
                  });
                  toast.success("You're on the waitlist — we'll email you when a slot opens.");
                } catch (err: any) {
                  toast.error(err?.message || 'Could not join the waitlist');
                }
              }}
            />
            )}
            <div className="flex justify-between pt-2">
              {effectiveStep > 0 ? (
                <Button variant="ghost" className="rounded-full" onClick={() => setStep(effectiveStep - 1)}>
                  Back
                </Button>
              ) : (
                <span />
              )}
              <Button
                className="rounded-full"
                disabled={isSportsFlow && selectedEvent ? false : !selectedSlot}
                onClick={() => setStep(effectiveStep + 1)}
              >
                Continue
              </Button>
            </div>
          </section>
        )}

        {/* Final steps: category details (confirm) then review & confirm */}
        {(stepKind === 'confirm' || stepKind === 'review') && (selectedSlot || selectedEvent) && (
          <section className="space-y-6">
            {(stepKind === 'review' || !isRestaurantFlow) && (
              <div className="rounded-2xl border border-border bg-secondary/50 p-5 text-sm">
                {selectedEvent ? (
                  <div>
                    <p className="font-medium text-foreground">{selectedEvent.name}</p>
                    <p className="mt-1 text-muted-foreground">
                      {formatDateHuman(selectedEvent.date)} · {formatTime12(selectedEvent.start_time)}–
                      {formatTime12(selectedEvent.end_time)}
                    </p>
                    <p className="mt-1 text-muted-foreground">
                      {selectedEvent.places_left} of {selectedEvent.capacity} places left
                      {selectedEvent.court_labels.length > 0
                        ? ' · ' + selectedEvent.court_labels.join(', ')
                        : ''}
                    </p>
                  </div>
                ) : selectedSlot ? (
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-medium text-foreground">
                        {selectedService?.name || (isRestaurantFlow ? 'Table reservation' : '')}
                      </p>
                      <p className="mt-1 text-muted-foreground">
                        {formatDateHuman(selectedSlot.date)} · {formatTime12(selectedSlot.start_time)}
                        {isRestaurantFlow
                          ? ' · ' + (provider.reservation_duration_minutes ?? 60) + ' min reservation'
                          : '–' + formatTime12(selectedSlot.end_time)}
                      </p>
                      {!isRestaurantFlow && (
                        <p className="mt-1 text-muted-foreground">
                          {professionals.find((pl) => pl.id === selectedSlot.professional_id)?.name ||
                            'Any ' + template.terminology.teamSingular.toLowerCase()}
                          {bookingMetadata.resource_label ? ' · ' + bookingMetadata.resource_label : ''}
                        </p>
                      )}
                      {isRestaurantFlow && (
                        <p className="mt-1 text-muted-foreground">
                          {Number(bookingMetadata.party_size) || 0} guest(s)
                          {bookingMetadata.seating_area
                            ? ' · ' + bookingMetadata.seating_area + ' (request, not guaranteed)'
                            : ''}
                        </p>
                      )}
                    </div>
                    {formatZAR(totalEstimatedPrice) && (
                      <div className="text-right">
                        <p className="font-display text-lg text-foreground">
                          {formatZAR(totalEstimatedPrice)}
                        </p>
                        {addonsTotal > 0 && (
                          <p className="text-[11px] text-muted-foreground">
                            incl. {formatZAR(addonsTotal)} extras
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                ) : null}
                <p className="mt-2.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Banknote className="h-3.5 w-3.5 shrink-0 text-primary" />
                  <span>
                    Pay in person at {provider.name} — no payment or booking fee is charged in this
                    app.
                  </span>
                </p>
                {provider.require_booking_approval && (
                  <p className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-foreground">
                    Note: {provider.name} reviews and confirms booking requests manually. You will be
                    notified once approved.
                  </p>
                )}
                {(provider.booking_policy || provider.cancellation_policy) && (
                  <div className="mt-2.5 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
                    {provider.booking_policy && <p>{provider.booking_policy}</p>}
                    {provider.cancellation_policy && (
                      <p className="mt-1">
                        <strong className="text-foreground">Cancellation policy: </strong>
                        {provider.cancellation_policy}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Category-Specific Intake & owner-defined extras */}
            {stepKind === 'confirm' && !selectedEvent && (
              <CategoryBookingIntake
                template={template}
                metadata={bookingMetadata}
                onChange={setBookingMetadata}
                provider={provider}
              />
            )}

            {/* Restaurants: check seats as soon as the party size is entered. */}
            {isRestaurantFlow && stepKind === 'confirm' && selectedSlot && restaurantSeatsShort && (
              <p className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                Not enough seats remain at {formatTime12(selectedSlot.start_time)} for{' '}
                {partySizeForSeats} guests. Go back and choose another time.
              </p>
            )}

            {isAuthenticated && (isFinalStep || (isRestaurantFlow && stepKind === 'confirm')) && (
              <div className="space-y-4">
                <div>
                  <Label htmlFor="name">Your name</Label>
                  <Input
                    id="name"
                    value={customerDetails.name}
                    onChange={(e) =>
                      setCustomerDetails({ ...customerDetails, name: e.target.value })
                    }
                    className="mt-2"
                  />
                </div>
                <div>
                  <Label htmlFor="phone">Phone number</Label>
                  <Input
                    id="phone"
                    value={customerDetails.phone}
                    onChange={(e) =>
                      setCustomerDetails({ ...customerDetails, phone: e.target.value })
                    }
                    placeholder="So the business can reach you"
                    className="mt-2"
                  />
                </div>
                <div>
                  <Label htmlFor="notes">Anything to add?</Label>
                  <Textarea
                    id="notes"
                    value={customerDetails.notes}
                    onChange={(e) =>
                      setCustomerDetails({ ...customerDetails, notes: e.target.value })
                    }
                    placeholder={
                      provider.category === 'Doctor' || provider.category === 'Dentist'
                        ? 'Optional scheduling notes (please do not enter confidential medical records or emergency symptoms)'
                        : 'Optional details for the business'
                    }
                    className="mt-2"
                  />
                </div>
              </div>
            )}

            {isFinalStep && !isAuthenticated && (
              <GuestCheckout
                defaultName={customerDetails.name}
                defaultPhone={customerDetails.phone}
                onVerified={(u, t, name, phone) => {
                  adoptSession(u, t);
                  setCustomerDetails((prev) => ({
                    ...prev,
                    name: name || prev.name,
                    phone: phone || prev.phone,
                  }));
                  if (selectedEvent) {
                    void submitEventSignup();
                  } else {
                    void submitBooking(u, { name, phone });
                  }
                }}
                onFallback={() => navigateToLogin()}
              />
            )}

            <div className="flex justify-between pt-2">
              <Button
                variant="ghost"
                className="rounded-full"
                onClick={() => setStep(Math.max(0, effectiveStep - 1))}
              >
                Back
              </Button>
              {!isFinalStep ? (
                <Button
                  className="rounded-full"
                  onClick={() => {
                    if (isRestaurantFlow && !(Number(bookingMetadata.party_size) >= 1)) {
                      toast.error('Please enter your party size.');
                      return;
                    }
                    if (isRestaurantFlow && restaurantSeatsShort) {
                      toast.error('Not enough seats remain at that time for your party.');
                      return;
                    }
                    setStep(effectiveStep + 1);
                  }}
                >
                  Continue
                </Button>
              ) : (
                isAuthenticated && user && (
                  <Button
                    className="rounded-full"
                    disabled={submitting}
                    onClick={() => (selectedEvent ? void submitEventSignup() : void submitBooking())}
                  >
                    {submitting
                      ? 'Confirming…'
                      : selectedEvent
                        ? 'Sign up for event'
                        : 'Confirm booking'}
                  </Button>
                )
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
