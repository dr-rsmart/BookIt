/**
 * Booking Email Context (rich notification cards)
 * ------------------------------------------------
 * Pure builder that turns a booking into a labeled details card + plain-text
 * body for BOTH provider and customer audiences. Carried as a snapshot in the
 * notification `data` so the outbox renders it crash-safe with no extra reads.
 */

import type { BookingStatus } from '@prisma/client';

export type BookingEmailAudience = 'provider' | 'customer';

export interface BookingEmailSource {
  id: string;
  providerName: string;
  serviceName: string;
  professionalName?: string | null;
  customerName: string;
  customerEmail: string;
  customerPhone?: string | null;
  date: string;
  startTime: string;
  endTime: string;
  price?: unknown;
  notes?: string | null;
  metadata?: unknown;
  status?: BookingStatus | string;
}

export interface BookingEmailContext {
  intro: string;
  rows: Array<[string, string]>;
  body: string;
  path: string;
  ctaLabel: string;
}

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatDateHuman(dateStr?: string | null): string {
  if (!dateStr) return '';
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return String(dateStr);
  const dt = new Date(y, m - 1, d);
  return `${SHORT_DAYS[dt.getDay()]}, ${d} ${SHORT_MONTHS[dt.getMonth()]} ${y}`;
}

export function formatTime12(timeStr?: string | null): string {
  if (!timeStr) return '';
  const [h, m] = String(timeStr).split(':').map(Number);
  const period = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${String(m || 0).padStart(2, '0')} ${period}`;
}

export function formatZAR(amount: unknown): string | null {
  if (amount == null || amount === '') return null;
  const num = Number(amount);
  if (isNaN(num)) return null;
  const [intPart, decPart] = num.toFixed(2).split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return decPart === '00' ? `R${grouped}` : `R${grouped}.${decPart}`;
}

/** Compact, human-readable highlights from the category intake metadata. */
export function intakeHighlights(metadata: unknown): string {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return '';
  const m = metadata as Record<string, unknown>;
  const labels: Array<[string, string]> = [
    ['patient_type', 'Patient'],
    ['payment_method', 'Billing'],
    ['vehicle_reg', 'Vehicle'],
    ['vehicle_make_model', 'Vehicle'],
    ['party_size', 'Party size'],
    ['sport_type', 'Sport'],
    ['subject', 'Subject'],
    ['pet_name', 'Pet'],
    ['event_type', 'Event'],
    ['trade_category', 'Trade'],
    ['meeting_format', 'Format'],
    ['location_mode', 'Location'],
  ];
  const bits: string[] = [];
  for (const [key, label] of labels) {
    const v = m[key];
    if (v != null && String(v).trim()) bits.push(`${label}: ${String(v).trim()}`);
    if (bits.length >= 3) break;
  }
  return bits.join(' · ');
}

function introFor(
  kind: string,
  audience: BookingEmailAudience,
  b: BookingEmailSource,
  extraNote?: string,
): string {
  if (audience === 'provider') {
    switch (kind) {
      case 'pending':
        return 'A booking request awaits your approval.';
      case 'cancelled_by_customer':
        return `${b.customerName} cancelled this booking. The slot has reopened.`;
      case 'rescheduled_by_customer':
        return `${b.customerName} moved this booking.${extraNote ? ` ${extraNote}` : ''} The old slot reopened.`;
      case 'unacked':
        return 'This booking has not been viewed yet. Open your dashboard to confirm awareness.';
      default:
        return 'A new booking has been made.';
    }
  }
  switch (kind) {
    case 'pending':
      return 'Your request was sent and awaits business approval.';
    case 'approved':
      return 'Your booking is confirmed.';
    case 'cancelled':
      return 'This booking was cancelled.';
    case 'rescheduled':
      return `Your appointment was moved.${extraNote ? ` ${extraNote}` : ''}`;
    case 'reminder':
      return 'Reminder: you have an upcoming appointment.';
    case 'series':
      return extraNote || 'Your appointments were scheduled.';
    default:
      return "You're booked in.";
  }
}

export function buildBookingEmailContext(
  b: BookingEmailSource,
  audience: BookingEmailAudience,
  kind: string,
  opts: { managePath?: string; address?: string; extraNote?: string } = {},
): BookingEmailContext {
  const when = `${formatDateHuman(b.date)} · ${formatTime12(b.startTime)}–${formatTime12(b.endTime)}`;
  const price = formatZAR(b.price);
  const practitioner = b.professionalName || 'Any available';
  const ref = `#${String(b.id).slice(-8)}`;

  const rows: Array<[string, string]> = [['When', when]];
  if (audience === 'provider') {
    rows.push(['Customer', b.customerName]);
    const contact = [b.customerPhone, b.customerEmail].filter(Boolean).join(' · ');
    if (contact) rows.push(['Contact', contact]);
    rows.push(['Practitioner', practitioner]);
    rows.push(['Service', b.serviceName]);
    if (price) rows.push(['Price', `${price} (pay in person)`]);
    const noteBits = [b.notes, intakeHighlights(b.metadata), opts.extraNote]
      .filter(Boolean)
      .join(' · ');
    if (noteBits) rows.push(['Notes', noteBits]);
    rows.push(['Ref', ref]);
  } else {
    rows.push(['Business', opts.address ? `${b.providerName} · ${opts.address}` : b.providerName]);
    rows.push(['Practitioner', practitioner]);
    rows.push(['Service', b.serviceName]);
    if (price) rows.push(['Price', `${price} (pay in person)`]);
    rows.push(['Ref', ref]);
  }

  const intro = introFor(kind, audience, b, opts.extraNote);
  const body = [intro, ...rows.map(([label, value]) => `${label}: ${value}`)].join('\n');
  const path = audience === 'provider' ? '/dashboard/bookings' : opts.managePath || '/my-bookings';
  const ctaLabel = audience === 'provider' ? 'Open dashboard' : 'View / reschedule';

  return { intro, rows, body, path, ctaLabel };
}