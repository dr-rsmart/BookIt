/**
 * Entity Serializers
 * ------------------
 * Maps Prisma models (`Provider`, `Service`, `Professional`, `Slot`, `Booking`)
 * to clean JSON payloads supporting both snake_case (Base44 like-for-like UI)
 * and camelCase (TimeTrack enterprise conventions).
 */

import type {
  Provider,
  Service,
  Professional,
  Slot,
  Booking,
} from '@prisma/client';

export interface WorkingHoursDay {
  day: string;
  open: string;
  close: string;
  closed: boolean;
}

export interface ProviderResource {
  id: string;
  label: string;
}

export interface ProviderAddon {
  id: string;
  label: string;
  price: number;
}

export interface ProviderRecord {
  id: string;
  name: string;
  category: string;
  template_id: string;
  tagline: string;
  about: string;
  phone: string;
  email: string;
  website: string;
  street: string;
  city: string;
  postcode: string;
  country: string;
  cover_image: string;
  working_hours: WorkingHoursDay[];
  owner_email: string;
  ownerUserId?: string | null;
  status: 'published' | 'draft';
  isActive: boolean;
  billingTier?: string;
  vatNumber?: string;
  registrationNumber?: string;
  primaryContactName?: string;
  slot_cutoff_minutes: number;
  require_booking_approval: boolean;
  auto_complete_bookings: boolean;
  reminder_minutes_before: number;
  booking_policy: string;
  cancellation_policy: string;
  resources_enabled: boolean;
  resources: ProviderResource[];
  addons: ProviderAddon[];
  seating_areas: string[];
  booking_buffer_minutes: number;
  reservation_duration_minutes: number;
  menu_pdf_url: string;
  daily_vehicle_limit: number;
  drop_off_window_start: string;
  drop_off_window_end: string;
  terminology: Record<string, string>;
  intake_options: Record<string, string[]>;
  created_date: string;
  updated_date: string;
}

/** Labels an owner may rename (customer-facing wording). */
export const TERMINOLOGY_KEYS = [
  'teamSingular',
  'teamPlural',
  'serviceSingular',
  'servicePlural',
  'resourceSingular',
  'resourcePlural',
  'customerSingular',
  'customerPlural',
  'bookingSingular',
  'bookingPlural',
  'bookCtaLabel',
] as const;

/** Booking questions whose choices an owner may set (empty list = question hidden). */
export const INTAKE_OPTION_KEYS = [
  'sport_type',
  'subject',
  'academic_level',
  'trade_category',
  'practice_area',
  'event_type',
  'service_style',
  'room_layout',
  'hire_duration',
] as const;

export function sanitizeTerminology(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const key of TERMINOLOGY_KEYS) {
    const v = String((raw as Record<string, unknown>)[key] ?? '').trim().slice(0, 60);
    if (v) out[key] = v;
  }
  return out;
}

export function sanitizeIntakeOptions(raw: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const key of INTAKE_OPTION_KEYS) {
    const v = (raw as Record<string, unknown>)[key];
    if (Array.isArray(v)) {
      out[key] = [...new Set(v.map((x) => String(x).trim().slice(0, 80)).filter(Boolean))].slice(0, 30);
    }
  }
  return out;
}

const LEGACY_TO_TEMPLATE_MAP: Record<string, string> = {
  Doctor: 'Healthcare',
  Dentist: 'Healthcare',
  Salon: 'Hair, Beauty & Wellness',
  'Spa & Wellness': 'Hair, Beauty & Wellness',
  Mechanic: 'Automotive',
  Fitness: 'Fitness & Classes',
  Other: 'Professional Consultations',
};

export const ALL_CATEGORY_TEMPLATES = [
  'Hair, Beauty & Wellness',
  'Healthcare',
  'Fitness & Classes',
  'Sport Facilities',
  'Tuition',
  'Restaurants & Cafes',
  'Catering & Events',
  'Venues & Spaces',
  'Home & Trade Services',
  'Automotive',
  'Pet Services',
  'Photography & Creative Services',
  'Professional Consultations',
] as const;

export function inferTemplateId(category?: string | null, explicitTemplateId?: string | null): string {
  if (explicitTemplateId && explicitTemplateId.trim()) {
    const match = ALL_CATEGORY_TEMPLATES.find(
      (t) => t.toLowerCase() === explicitTemplateId.trim().toLowerCase(),
    );
    if (match) return match;
  }
  if (category && category.trim()) {
    const direct = ALL_CATEGORY_TEMPLATES.find(
      (t) => t.toLowerCase() === category.trim().toLowerCase(),
    );
    if (direct) return direct;
    if (LEGACY_TO_TEMPLATE_MAP[category.trim()]) {
      return LEGACY_TO_TEMPLATE_MAP[category.trim()];
    }
  }
  return 'Professional Consultations';
}

export function expandCategoryFilterValues(categoryFilter: string): string[] {
  const trimmed = categoryFilter.trim();
  const values = new Set<string>([trimmed]);
  const templateMatch = ALL_CATEGORY_TEMPLATES.find(
    (t) => t.toLowerCase() === trimmed.toLowerCase(),
  );
  if (templateMatch) {
    values.add(templateMatch);
    for (const [legacy, tpl] of Object.entries(LEGACY_TO_TEMPLATE_MAP)) {
      if (tpl === templateMatch && legacy !== 'Other') {
        values.add(legacy);
      }
    }
  } else if (LEGACY_TO_TEMPLATE_MAP[trimmed] && trimmed !== 'Other') {
    values.add(LEGACY_TO_TEMPLATE_MAP[trimmed]);
  }
  return Array.from(values);
}

export interface ServiceRecord {
  id: string;
  provider_id: string;
  name: string;
  description: string;
  duration_minutes: number;
  price: number | null;
  price_note: string;
  professional_ids: string[];
  kind: 'private' | 'group' | string;
  capacity: number;
  active: boolean;
  created_date: string;
  updated_date: string;
}

export interface ProfessionalRecord {
  id: string;
  provider_id: string;
  name: string;
  email?: string | null;
  title: string;
  bio: string;
  photo_url: string;
  service_ids: string[];
  active: boolean;
  has_login?: boolean;
  login_role?: string | null;
  created_date: string;
  updated_date: string;
}

export interface SlotRecord {
  id: string;
  provider_id: string;
  professional_id: string;
  service_id: string | null;
  date: string;
  start_time: string;
  end_time: string;
  cutoff_minutes: number;
  capacity: number;
  seats_booked: number;
  status: 'open' | 'booked' | 'blocked';
  booking_id: string | null;
  created_date: string;
  updated_date: string;
}

export interface BookingRecord {
  id: string;
  provider_id: string;
  provider_name: string;
  service_id: string | null;
  service_name: string;
  professional_id: string | null;
  professional_name: string | null;
  slot_id: string | null;
  customer_id: string | null;
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  date: string;
  start_time: string;
  end_time: string;
  price: number | null;
  notes: string;
  metadata: Record<string, unknown>;
  status: 'pending' | 'confirmed' | 'completed' | 'cancelled' | 'no_show';
  reminder_sent_at: string | null;
  provider_ack_at: string | null;
  created_date: string;
  updated_date: string;
}

export const DEFAULT_WORKING_HOURS: WorkingHoursDay[] = [
  { day: 'Monday', open: '09:00', close: '17:00', closed: false },
  { day: 'Tuesday', open: '09:00', close: '17:00', closed: false },
  { day: 'Wednesday', open: '09:00', close: '17:00', closed: false },
  { day: 'Thursday', open: '09:00', close: '17:00', closed: false },
  { day: 'Friday', open: '09:00', close: '17:00', closed: false },
  { day: 'Saturday', open: '09:00', close: '17:00', closed: false },
  { day: 'Sunday', open: '09:00', close: '17:00', closed: true },
];

/** Uploaded restaurant menus are stored as base64 PDF data URIs. */
export const MENU_PDF_DATA_URI = /^data:application\/pdf(?:;[^,]*)?;base64,([a-z0-9+/=\s]+)$/i;

/** Public address of a business's menu PDF (relative to the API origin). */
export function menuPdfPath(providerId: string): string {
  return `/api/providers/${encodeURIComponent(providerId)}/menu.pdf`;
}

export function isServedMenuPath(value: string, providerId: string): boolean {
  return value.endsWith(menuPdfPath(providerId));
}

/**
 * Never ship the raw PDF in provider JSON: uploaded menus become the served PDF
 * address; https links pass through; anything else is dropped.
 */
function publicMenuUrl(providerId: string, stored: string | null | undefined): string {
  const v = String(stored || '').trim();
  if (!v) return '';
  if (MENU_PDF_DATA_URI.test(v) || isServedMenuPath(v, providerId)) return menuPdfPath(providerId);
  if (/^https:\/\/\S+$/i.test(v)) return v;
  return '';
}

export function serializeProvider(
  p: Omit<
    Provider,
    | 'templateId'
    | 'slotCutoffMinutes'
    | 'requireBookingApproval'
    | 'autoCompleteBookings'
    | 'reminderMinutesBefore'
    | 'bookingPolicy'
    | 'cancellationPolicy'
    | 'resourcesEnabled'
    | 'resources'
    | 'addons'
    | 'seatingAreas'
    | 'bookingBufferMinutes'
    | 'reservationDurationMinutes'
    | 'menuPdfUrl'
    | 'dailyVehicleLimit'
    | 'dropOffWindowStart'
    | 'dropOffWindowEnd'
    | 'terminology'
    | 'intakeOptions'
  > & {
    terminology?: unknown;
    intakeOptions?: unknown;
    templateId?: string | null;
    slotCutoffMinutes?: number | null;
    requireBookingApproval?: boolean | null;
    autoCompleteBookings?: boolean | null;
    reminderMinutesBefore?: number | null;
    bookingPolicy?: string | null;
    cancellationPolicy?: string | null;
    resourcesEnabled?: boolean | null;
    resources?: unknown;
    addons?: unknown;
    seatingAreas?: unknown;
    bookingBufferMinutes?: number | null;
    reservationDurationMinutes?: number | null;
    menuPdfUrl?: string | null;
    dailyVehicleLimit?: number | null;
    dropOffWindowStart?: string | null;
    dropOffWindowEnd?: string | null;
  },
): ProviderRecord {
  const rawHours = Array.isArray(p.workingHours)
    ? (p.workingHours as unknown as WorkingHoursDay[])
    : DEFAULT_WORKING_HOURS;
  return {
    id: p.id,
    name: p.name,
    category: p.category,
    template_id: inferTemplateId(p.category, p.templateId),
    tagline: p.tagline || '',
    about: p.about || '',
    phone: p.phone || '',
    email: p.email || '',
    website: p.website || '',
    street: p.street || '',
    city: p.city || '',
    postcode: p.postcode || '',
    country: p.country || 'South Africa',
    cover_image: p.coverImage || '',
    working_hours: rawHours.length > 0 ? rawHours : DEFAULT_WORKING_HOURS,
    owner_email: p.ownerEmail,
    ownerUserId: p.ownerUserId,
    status: p.status,
    isActive: p.isActive,
    billingTier: p.billingTier,
    vatNumber: p.vatNumber || '',
    registrationNumber: p.registrationNumber || '',
    primaryContactName: p.primaryContactName || '',
    slot_cutoff_minutes:
      typeof p.slotCutoffMinutes === 'number' && !Number.isNaN(p.slotCutoffMinutes)
        ? Math.max(0, p.slotCutoffMinutes)
        : 15,
    require_booking_approval: Boolean(p.requireBookingApproval),
    auto_complete_bookings: p.autoCompleteBookings !== false,
    reminder_minutes_before:
      typeof p.reminderMinutesBefore === 'number' && !Number.isNaN(p.reminderMinutesBefore)
        ? Math.max(5, p.reminderMinutesBefore)
        : 1440,
    booking_policy: p.bookingPolicy || '',
    cancellation_policy: p.cancellationPolicy || '',
    resources_enabled: Boolean(p.resourcesEnabled),
    resources: Array.isArray(p.resources) ? (p.resources as unknown as ProviderResource[]) : [],
    addons: Array.isArray(p.addons) ? (p.addons as unknown as ProviderAddon[]) : [],
    seating_areas: Array.isArray(p.seatingAreas) ? (p.seatingAreas as unknown as string[]) : [],
    booking_buffer_minutes: Math.max(0, Math.round(Number(p.bookingBufferMinutes ?? 0) || 0)),
    reservation_duration_minutes: Math.max(15, Math.round(Number(p.reservationDurationMinutes ?? 60) || 60)),
    menu_pdf_url: publicMenuUrl(p.id, p.menuPdfUrl),
    daily_vehicle_limit: Math.max(0, Math.round(Number(p.dailyVehicleLimit ?? 0) || 0)),
    drop_off_window_start: p.dropOffWindowStart || '09:00',
    drop_off_window_end: p.dropOffWindowEnd || '11:00',
    terminology: sanitizeTerminology(p.terminology),
    intake_options: sanitizeIntakeOptions(p.intakeOptions),
    created_date: p.createdAt.toISOString(),
    updated_date: p.updatedAt.toISOString(),
  };
}

export function serializeService(
  s: Omit<Service, 'kind' | 'capacity'> & { kind?: string | null; capacity?: number | null },
): ServiceRecord {
  return {
    id: s.id,
    provider_id: s.providerId,
    name: s.name,
    description: s.description || '',
    duration_minutes: s.durationMinutes,
    price: s.price != null ? Number(s.price) : null,
    price_note: s.priceNote || '',
    professional_ids: s.professionalIds || [],
    kind: s.kind === 'group' ? 'group' : 'private',
    capacity: Math.max(1, Math.round(Number(s.capacity ?? 1) || 1)),
    active: s.active,
    created_date: s.createdAt.toISOString(),
    updated_date: s.updatedAt.toISOString(),
  };
}

export function serializeProfessional(
  p: Professional,
  loginMeta?: { has_login?: boolean; login_role?: string | null },
): ProfessionalRecord {
  return {
    id: p.id,
    provider_id: p.providerId,
    name: p.name,
    email: p.email ?? null,
    title: p.title || '',
    bio: p.bio || '',
    photo_url: p.photoUrl || '',
    service_ids: p.serviceIds || [],
    active: p.active,
    ...(loginMeta?.has_login !== undefined ? { has_login: loginMeta.has_login } : {}),
    ...(loginMeta?.login_role !== undefined ? { login_role: loginMeta.login_role } : {}),
    created_date: p.createdAt.toISOString(),
    updated_date: p.updatedAt.toISOString(),
  };
}

export function serializeSlot(
  s: Omit<Slot, 'cutoffMinutes' | 'capacity' | 'seatsBooked'> & {
    cutoffMinutes?: number | null;
    capacity?: number | null;
    seatsBooked?: number | null;
  },
): SlotRecord {
  return {
    id: s.id,
    provider_id: s.providerId,
    professional_id: s.professionalId,
    service_id: s.serviceId ?? null,
    date: s.date,
    start_time: s.startTime,
    end_time: s.endTime,
    cutoff_minutes:
      typeof s.cutoffMinutes === 'number' && !Number.isNaN(s.cutoffMinutes)
        ? Math.max(0, s.cutoffMinutes)
        : 15,
    capacity: Math.max(1, Math.round(Number(s.capacity ?? 1) || 1)),
    seats_booked: Math.max(0, Math.round(Number(s.seatsBooked ?? 0) || 0)),
    status: s.status,
    booking_id: s.bookingId ?? null,
    created_date: s.createdAt.toISOString(),
    updated_date: s.updatedAt.toISOString(),
  };
}

export function serializeBooking(
  b: Omit<
    Booking,
    | 'metadata'
    | 'idempotencyKey'
    | 'providerAckAt'
    | 'escalatedAt'
    | 'secondReminderSentAt'
    | 'providerConfirmedAt'
    | 'arrivedAt'
    | 'dayReminderSentAt'
    | 'atRiskNotifiedAt'
  > & {
    metadata?: unknown;
    idempotencyKey?: string | null;
    providerAckAt?: Date | null;
    escalatedAt?: Date | null;
    secondReminderSentAt?: Date | null;
    providerConfirmedAt?: Date | null;
    arrivedAt?: Date | null;
    dayReminderSentAt?: Date | null;
    atRiskNotifiedAt?: Date | null;
  },
): BookingRecord {
  const rawMeta =
    b.metadata && typeof b.metadata === 'object' && !Array.isArray(b.metadata)
      ? (b.metadata as Record<string, unknown>)
      : {};
  return {
    id: b.id,
    provider_id: b.providerId,
    provider_name: b.providerName,
    service_id: b.serviceId ?? null,
    service_name: b.serviceName,
    professional_id: b.professionalId ?? null,
    professional_name: b.professionalName ?? null,
    slot_id: b.slotId ?? null,
    customer_id: b.customerId ?? null,
    customer_name: b.customerName,
    customer_email: b.customerEmail,
    customer_phone: b.customerPhone || '',
    date: b.date,
    start_time: b.startTime,
    end_time: b.endTime,
    price: b.price != null ? Number(b.price) : null,
    notes: b.notes || '',
    metadata: rawMeta,
    status: b.status,
    reminder_sent_at: b.reminderSentAt ? b.reminderSentAt.toISOString() : null,
    provider_ack_at: b.providerAckAt ? b.providerAckAt.toISOString() : null,
    created_date: b.createdAt.toISOString(),
    updated_date: b.updatedAt.toISOString(),
  };
}
