/**
 * Booking Email Context + card tests (rich notification emails).
 */

import { describe, it, expect } from 'vitest';
import {
  buildBookingEmailContext,
  formatDateHuman,
  formatTime12,
  formatZAR,
  intakeHighlights,
  type BookingEmailSource,
} from '../bookingEmail.js';
import { buildBookingEmailHtml } from '../emailService.js';

const booking: BookingEmailSource = {
  id: 'cmxxxxxxxxxxxxabc12345',
  providerName: 'Sandton Medical & Family Clinic',
  serviceName: 'Executive Wellness Assessment',
  professionalName: 'Dr. Nkosi',
  customerName: 'Sipho Ndlovu',
  customerEmail: 'sipho@bookit.com',
  customerPhone: '082 555 0142',
  date: '2026-12-11',
  startTime: '15:45',
  endTime: '16:15',
  price: 650,
  notes: 'Returning patient',
  metadata: { patient_type: 'Returning patient', payment_method: 'Medical aid claim' },
};

describe('formatters', () => {
  it('formats date, 12h time and ZAR', () => {
    expect(formatDateHuman('2026-12-11')).toBe('Fri, 11 Dec 2026');
    expect(formatTime12('15:45')).toBe('3:45 PM');
    expect(formatTime12('00:05')).toBe('12:05 AM');
    expect(formatZAR(650)).toBe('R650');
    expect(formatZAR(1234.5)).toBe('R1 234.50');
    expect(formatZAR(null)).toBeNull();
  });

  it('extracts compact intake highlights', () => {
    expect(intakeHighlights(booking.metadata)).toContain('Patient: Returning patient');
    expect(intakeHighlights(null)).toBe('');
  });
});

describe('buildBookingEmailContext', () => {
  it('provider card includes customer contact, practitioner, price, notes, ref + dashboard CTA', () => {
    const ctx = buildBookingEmailContext(booking, 'provider', 'new');
    const labels = ctx.rows.map(([l]) => l);
    expect(labels).toEqual(
      expect.arrayContaining(['When', 'Customer', 'Contact', 'Practitioner', 'Service', 'Price', 'Notes', 'Ref']),
    );
    const contact = ctx.rows.find(([l]) => l === 'Contact')![1];
    expect(contact).toContain('082 555 0142');
    expect(contact).toContain('sipho@bookit.com');
    expect(ctx.rows.find(([l]) => l === 'When')![1]).toContain('3:45 PM–4:15 PM');
    expect(ctx.rows.find(([l]) => l === 'Price')![1]).toContain('R650');
    expect(ctx.path).toBe('/dashboard/bookings');
    expect(ctx.ctaLabel).toBe('Open dashboard');
    expect(ctx.body).toContain('Contact:');
  });

  it('customer card shows business + address, no customer contact, manage-link CTA', () => {
    const ctx = buildBookingEmailContext(booking, 'customer', 'confirmed', {
      managePath: '/r/token123',
      address: '12 Rivonia Rd, Sandton',
    });
    const labels = ctx.rows.map(([l]) => l);
    expect(labels).toContain('Business');
    expect(labels).not.toContain('Contact');
    expect(ctx.rows.find(([l]) => l === 'Business')![1]).toContain('12 Rivonia Rd, Sandton');
    expect(ctx.path).toBe('/r/token123');
    expect(ctx.ctaLabel).toBe('View / reschedule');
  });

  it('cancellation/reschedule intros reflect the event', () => {
    expect(buildBookingEmailContext(booking, 'provider', 'cancelled_by_customer').intro).toContain('cancelled');
    expect(buildBookingEmailContext(booking, 'provider', 'rescheduled_by_customer', { extraNote: '3:45 PM → 6:30 PM.' }).intro).toContain('moved');
  });
});

describe('buildBookingEmailHtml', () => {
  it('renders escaped labeled rows + action button', () => {
    const ctx = buildBookingEmailContext(booking, 'provider', 'new');
    const html = buildBookingEmailHtml({
      title: 'New booking: <Sipho>',
      intro: ctx.intro,
      rows: ctx.rows,
      ctaUrl: 'https://www.book-it.tech/dashboard/bookings',
      ctaLabel: ctx.ctaLabel,
    });
    expect(html).toContain('New booking: &lt;Sipho&gt;');
    expect(html).toContain('Contact');
    expect(html).toContain('sipho@bookit.com');
    expect(html).toContain('https://www.book-it.tech/dashboard/bookings');
    expect(html).toContain('Open dashboard');
    expect(html).toContain('BookIt!');
  });
});