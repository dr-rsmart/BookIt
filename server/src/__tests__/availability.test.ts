/**
 * Category-requirement availability rules (pure functions — no database).
 */
import { describe, it, expect } from 'vitest';
import {
  addMinutes,
  minutesBetween,
  conflictsWithBookings,
  coversWindow,
  remainingSeatsForWindow,
  pooledSeatsForWindow,
  validateCategoryMetadata,
  courtBlockedByEvent,
} from '../availability.js';
import { sanitizeTerminology, sanitizeIntakeOptions, serializeProvider } from '../serializers.js';

const day = '2026-12-14';

describe('booking buffer (business-wide time after each booking)', () => {
  const booked = [{ date: day, startTime: '16:00', endTime: '17:00' }];

  it('blocks starts before 17:15 with a 15-minute buffer after a 16:00–17:00 booking', () => {
    expect(conflictsWithBookings({ date: day, startTime: '17:00', endTime: '17:30' }, booked, 15)).toBe(true);
    expect(conflictsWithBookings({ date: day, startTime: '17:10', endTime: '17:40' }, booked, 15)).toBe(true);
    expect(conflictsWithBookings({ date: day, startTime: '17:15', endTime: '17:45' }, booked, 15)).toBe(false);
  });

  it('blocks a booking whose own buffer would run into a later booking', () => {
    // 15:00–15:50 + 15 min buffer = 16:05, past the 16:00 start of the existing booking.
    expect(conflictsWithBookings({ date: day, startTime: '15:00', endTime: '15:50' }, booked, 15)).toBe(true);
    expect(conflictsWithBookings({ date: day, startTime: '15:00', endTime: '15:45' }, booked, 15)).toBe(false);
  });

  it('with no buffer only true overlaps conflict, and other days never do', () => {
    expect(conflictsWithBookings({ date: day, startTime: '17:00', endTime: '17:30' }, booked, 0)).toBe(false);
    expect(conflictsWithBookings({ date: day, startTime: '16:30', endTime: '17:30' }, booked, 0)).toBe(true);
    expect(
      conflictsWithBookings({ date: '2026-12-15', startTime: '16:00', endTime: '17:00' }, booked, 15),
    ).toBe(false);
  });

  it('keeps the real appointment end time (buffer is blocked time, not booking length)', () => {
    expect(addMinutes('16:00', 60)).toBe('17:00');
    expect(minutesBetween('16:00', '17:00')).toBe(60);
  });
});

describe('service length must fit the chosen person’s free time', () => {
  const thirtyMinuteSlots = [
    { startTime: '09:00', endTime: '09:30' },
    { startTime: '09:30', endTime: '10:00' },
    { startTime: '10:30', endTime: '11:00' },
  ];

  it('a 45-minute haircut at 09:00 fits across two free slots', () => {
    expect(coversWindow('09:00', addMinutes('09:00', 45), thirtyMinuteSlots)).toBe(true);
  });

  it('a 45-minute haircut at 09:30 does not fit (gap at 10:00)', () => {
    expect(coversWindow('09:30', addMinutes('09:30', 45), thirtyMinuteSlots)).toBe(false);
  });

  it('a 30-minute consultation with a 15-minute buffer at 10:00 blocks until 10:45', () => {
    const booked = [{ date: day, startTime: '10:00', endTime: addMinutes('10:00', 30) }];
    expect(conflictsWithBookings({ date: day, startTime: '10:30', endTime: '11:00' }, booked, 15)).toBe(true);
    expect(conflictsWithBookings({ date: day, startTime: '10:45', endTime: '11:15' }, booked, 15)).toBe(false);
  });
});


describe('restaurant seats across the full reservation length', () => {
  const seatTimes = [
    { startTime: '18:00', endTime: '18:30', capacity: 40, seatsBooked: 8 },
    { startTime: '18:30', endTime: '19:00', capacity: 40, seatsBooked: 13 },
    { startTime: '19:00', endTime: '19:30', capacity: 40, seatsBooked: 38 },
  ];

  it('shows 32/40 at 18:00 after two parties of four', () => {
    expect(remainingSeatsForWindow(seatTimes, '18:00', '18:30')).toBe(32);
  });

  it('a 90-minute 18:00 reservation is limited by its tightest interval (19:00 has 2 left)', () => {
    expect(remainingSeatsForWindow(seatTimes, '18:00', addMinutes('18:00', 90))).toBe(2);
  });

  it('returns null when no seat times were opened in the window', () => {
    expect(remainingSeatsForWindow(seatTimes, '21:00', '22:00')).toBeNull();
  });

  it('pools seats across sections for the same time instead of double-counting', () => {
    const twoSections = [
      { startTime: '18:00', endTime: '18:30', capacity: 20, seatsBooked: 4 },
      { startTime: '18:00', endTime: '18:30', capacity: 20, seatsBooked: 4 },
      { startTime: '18:30', endTime: '19:00', capacity: 40, seatsBooked: 5 },
    ];
    expect(pooledSeatsForWindow(twoSections, '18:00', '18:30')).toEqual({ remaining: 32, capacity: 40 });
    // A 60-minute reservation is limited by its tightest period (18:00 has 32 left).
    expect(pooledSeatsForWindow(twoSections, '18:00', '19:00')?.remaining).toBe(32);
    expect(pooledSeatsForWindow(twoSections, '21:00', '22:00')).toBeNull();
  });
});

describe('required booking details (customer, staff and recurring bookings alike)', () => {
  it('requires a job address for home & trade bookings', () => {
    expect(validateCategoryMetadata('Home & Trade Services', {})).toMatch(/service address/i);
    expect(validateCategoryMetadata('Home & Trade Services', { service_address: '14 Oak Ave' })).toBeNull();
  });

  it('requires registration, VIN, mileage and reason for automotive drop-offs', () => {
    const base = { vehicle_reg: 'CA 1', vehicle_vin: 'VIN', odometer_km: '1000' };
    expect(validateCategoryMetadata('Automotive', base)).toMatch(/reason for visit/i);
    expect(validateCategoryMetadata('Automotive', { ...base, visit_reason: 'Service' })).toBeNull();
  });

  it('requires a party size for restaurants and nothing extra for salons', () => {
    expect(validateCategoryMetadata('Restaurants & Cafes', {})).toMatch(/party size/i);
    expect(validateCategoryMetadata('Restaurants & Cafes', { party_size: 4 })).toBeNull();
    expect(validateCategoryMetadata('Hair, Beauty & Wellness', {})).toBeNull();
  });
});

describe('venue events block court hire', () => {
  const events = [{ date: day, startTime: '18:00', endTime: '21:00', courtIds: ['court-1'] }];

  it('blocks the event court but leaves other courts available', () => {
    const at = { date: day, startTime: '19:00', endTime: '20:00' };
    expect(courtBlockedByEvent({ ...at, professionalId: 'court-1' }, events)).toBe(true);
    expect(courtBlockedByEvent({ ...at, professionalId: 'court-2' }, events)).toBe(false);
  });
});

describe('business-owned wording and menu', () => {
  it('keeps only known, non-empty terminology overrides', () => {
    expect(sanitizeTerminology({ teamSingular: ' Barber ', unknownKey: 'x', teamPlural: '' })).toEqual({
      teamSingular: 'Barber',
    });
  });

  it('keeps owner choice lists (an empty list hides the question)', () => {
    expect(
      sanitizeIntakeOptions({ sport_type: ['Padel', 'Padel', ' Tennis '], subject: [], bogus: ['x'] }),
    ).toEqual({ sport_type: ['Padel', 'Tennis'], subject: [] });
  });

  it('never ships an uploaded PDF in provider JSON — it becomes the served menu address', () => {
    const now = new Date();
    const record = serializeProvider({
      id: 'prov_1',
      name: 'Bistro',
      category: 'Restaurants & Cafes',
      tagline: '',
      about: '',
      phone: '',
      email: '',
      website: '',
      street: '',
      city: '',
      postcode: '',
      country: 'South Africa',
      coverImage: '',
      workingHours: [],
      ownerEmail: 'owner@example.com',
      ownerUserId: null,
      status: 'published',
      isActive: true,
      billingTier: 'standard',
      vatNumber: '',
      registrationNumber: '',
      primaryContactName: '',
      menuPdfUrl: 'data:application/pdf;base64,JVBERi0xLjQK',
      createdAt: now,
      updatedAt: now,
    });
    expect(record.menu_pdf_url).toBe('/api/providers/prov_1/menu.pdf');
    expect(record.terminology).toEqual({});
  });
});
