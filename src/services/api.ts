/**
 * BookIt! API Client
 * ------------------
 * Centralized fetch wrapper with credentials, session error interception,
 * and typed endpoints for Auth, Providers, Services, Professionals, Slots,
 * Bookings, Audit Logs, and Platform Master operations.
 */

import type {
  CurrentUser,
  ProviderRecord,
  ServiceRecord,
  ProfessionalRecord,
  SlotRecord,
  BookingRecord,
  AuditLogRecord,
  ReviewRecord,
  NotificationRecord,
  SupportTicketRecord,
  BookingReport,
  MasterUserItem,
  SessionErrorCode,
  VenueEventRecord,
} from '../../contracts';

export type {
  CurrentUser,
  ProviderRecord,
  ServiceRecord,
  ProfessionalRecord,
  SlotRecord,
  BookingRecord,
  AuditLogRecord,
  ReviewRecord,
  NotificationRecord,
  SupportTicketRecord,
  BookingReport,
  MasterUserItem,
  SessionErrorCode,
  VenueEventRecord,
};

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: { path: string; message: string }[];

  constructor(
    message: string,
    status: number,
    code?: string,
    details?: { path: string; message: string }[],
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type SessionHandler = (code: SessionErrorCode, message: string) => void;
let sessionHandler: SessionHandler | null = null;
let suppressUnauthenticated = false;
let bearerToken: string | null = null;

const API_BASE_URL =
  (typeof import.meta !== 'undefined' &&
    (import.meta as any).env &&
    ((import.meta as any).env.VITE_API_BASE_URL ||
      (import.meta as any).env.EXPO_PUBLIC_API_URL)) ||
  '';

/** Absolute URL for a served API path (e.g. a restaurant's /api/providers/:id/menu.pdf). */
export function apiAssetUrl(path: string): string {
  return /^https?:\/\//i.test(path) ? path : `${API_BASE_URL}${path}`;
}

export function setAuthBearerToken(token: string | null): void {
  bearerToken = token;
}

export function getAuthBearerToken(): string | null {
  return bearerToken;
}

export function registerSessionHandler(handler: SessionHandler | null): void {
  sessionHandler = handler;
}

export function suppressUnauthenticatedErrors(): () => void {
  suppressUnauthenticated = true;
  return () => {
    suppressUnauthenticated = false;
  };
}

function notifySessionError(code: SessionErrorCode, message: string): void {
  if (code === 'UNAUTHENTICATED' && suppressUnauthenticated) return;
  if (sessionHandler) sessionHandler(code, message);
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const { headers: optionHeaders, ...requestOptions } = options;
  const authHeaders: Record<string, string> = bearerToken
    ? { Authorization: `Bearer ${bearerToken}` }
    : {};
  const res = await fetch(`${API_BASE_URL}/api${path}`, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
      ...((optionHeaders as Record<string, string>) || {}),
    },
    ...requestOptions,
    // P1: bounded requests — a hung fetch must not freeze the booking flow.
    // Guarded for older WebViews lacking AbortSignal.timeout.
    signal:
      requestOptions.signal ??
      (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(30_000)
        : undefined),
  });

  if (!res.ok) {
    let body: Record<string, unknown> = {};
    try {
      body = await res.json();
    } catch {
      // non-JSON
    }
    const code = body.code as string | undefined;
    const errorMsg = (body.error as string) || `Request failed (${res.status})`;

    if (res.status === 401) {
      const isCredentialCheck =
        path.startsWith('/auth/login') ||
        path.startsWith('/auth/register') ||
        path.startsWith('/auth/change-password');
      if (!isCredentialCheck) {
        notifySessionError('UNAUTHENTICATED', errorMsg);
      }
    } else if (res.status === 403 && (code === 'COMPANY_SUSPENDED' || code === 'USER_BLOCKED')) {
      notifySessionError(code, errorMsg);
    }

    throw new ApiError(
      errorMsg,
      res.status,
      code,
      body.details as { path: string; message: string }[] | undefined,
    );
  }

  return res.json() as Promise<T>;
}

async function requestBlob(path: string): Promise<Blob> {
  const authHeaders: Record<string, string> = bearerToken
    ? { Authorization: `Bearer ${bearerToken}` }
    : {};
  const res = await fetch(`${API_BASE_URL}/api${path}`, {
    credentials: 'include',
    headers: authHeaders,
  });
  if (!res.ok) {
    throw new ApiError(`Export failed (${res.status})`, res.status);
  }
  return res.blob();
}

// ── Auth API ──
export const authApi = {
  login: (email: string, password: string) =>
    request<{ user: CurrentUser; token: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  register: (data: { email: string; password: string; fullName?: string; phone?: string }) =>
    request<{ user: CurrentUser; token: string }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  logout: () => request<{ success: boolean }>('/auth/logout', { method: 'POST' }),
  session: () =>
    request<{ authenticated: boolean; user: CurrentUser | null; token?: string }>('/auth/session'),
  me: () => request<CurrentUser>('/auth/me'),
  updateProfile: (data: { fullName: string; phone?: string }) =>
    request<{ user: CurrentUser }>('/auth/profile', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  changePassword: (data: { currentPassword?: string; newPassword: string }) =>
    request<{ success: boolean; message: string }>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  keepPassword: () =>
    request<{ success: boolean }>('/auth/keep-password', { method: 'POST' }),
  forgotPassword: (email: string) =>
    request<{
      success: boolean;
      message: string;
      adminEmail: string | null;
      adminName: string | null;
      providerName?: string | null;
    }>('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  resetPassword: (data: { token: string; newPassword: string }) =>
    request<{ success: boolean; message: string }>('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  sendOtp: (email: string) =>
    request<{ success: boolean; devCode?: string }>('/auth/otp/send', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  verifyOtp: (email: string, code: string) =>
    request<{ user: CurrentUser; token: string }>('/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify({ email, code }),
    }),
  deleteAccount: (data: { password: string; reason?: string }) =>
    request<{
      success: boolean;
      message: string;
      cancelledBookingsCount: number;
    }>('/auth/account', {
      method: 'DELETE',
      body: JSON.stringify(data),
    }),
};

// ── Providers API ──
export const providersApi = {
  list: (params?: {
    status?: string;
    category?: string;
    search?: string;
    owner_email?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.category) qs.set('category', params.category);
    if (params?.search) qs.set('search', params.search);
    if (params?.owner_email) qs.set('owner_email', params.owner_email);
    if (params?.limit) qs.set('limit', String(params.limit));
    const q = qs.toString();
    return request<{ items: ProviderRecord[] }>(`/providers${q ? `?${q}` : ''}`);
  },
  mine: () => request<{ provider: ProviderRecord | null }>('/providers/mine'),
  get: (id: string) => request<ProviderRecord>(`/providers/${encodeURIComponent(id)}`),
  create: (data: Partial<ProviderRecord>) =>
    request<ProviderRecord>('/providers', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  update: (id: string, data: Partial<ProviderRecord>) =>
    request<ProviderRecord>(`/providers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  dayCapacity: (id: string, date: string) =>
    request<{
      booked: number;
      limit: number;
      available: number | null;
      drop_off_start: string;
      drop_off_end: string;
    }>(`/providers/${encodeURIComponent(id)}/day-capacity?date=${encodeURIComponent(date)}`),
  report: (
    id: string,
    data: {
      reason: string;
      category?: 'inappropriate' | 'fraudulent' | 'impersonation' | 'medical_safety' | 'other';
      reporterEmail?: string;
    },
  ) =>
    request<{ success: boolean; message: string }>(
      `/providers/${encodeURIComponent(id)}/report`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      },
    ),
};

// ── Services API ──
export const servicesApi = {
  list: (params: { provider_id: string; active?: boolean; limit?: number }) => {
    const qs = new URLSearchParams({ provider_id: params.provider_id });
    if (params.active !== undefined) qs.set('active', String(params.active));
    if (params.limit) qs.set('limit', String(params.limit));
    return request<{ items: ServiceRecord[] }>(`/services?${qs.toString()}`);
  },
  create: (data: Partial<ServiceRecord> & { provider_id: string; name: string }) =>
    request<ServiceRecord>('/services', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  update: (id: string, data: Partial<ServiceRecord>) =>
    request<ServiceRecord>(`/services/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  delete: (id: string) =>
    request<{ success: boolean }>(`/services/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};

// ── Professionals API ──
/** Present only when the server just generated a one-time staff password (shown once). */
export type ProfessionalSaveResult = ProfessionalRecord & { temporary_password?: string };

export const professionalsApi = {
  list: (params: { provider_id: string; active?: boolean; limit?: number }) => {
    const qs = new URLSearchParams({ provider_id: params.provider_id });
    if (params.active !== undefined) qs.set('active', String(params.active));
    if (params.limit) qs.set('limit', String(params.limit));
    return request<{ items: ProfessionalRecord[] }>(`/professionals?${qs.toString()}`);
  },
  create: (data: Partial<ProfessionalRecord> & { provider_id: string; name: string }) =>
    request<ProfessionalSaveResult>('/professionals', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  update: (id: string, data: Partial<ProfessionalRecord>) =>
    request<ProfessionalSaveResult>(`/professionals/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  delete: (id: string) =>
    request<{ success: boolean }>(`/professionals/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  resetPassword: (id: string) =>
    request<{ success: boolean; message: string; temporary_password: string }>(
      `/professionals/${encodeURIComponent(id)}/reset-password`,
      { method: 'POST' },
    ),
};

// ── Slots API ──
export const slotsApi = {
  list: (params: {
    provider_id: string;
    professional_id?: string;
    service_id?: string;
    date?: string;
    date_gte?: string;
    status?: string;
    limit?: number;
    /** Only show starts where the person is free for this many minutes (+ buffer). */
    service_minutes?: number;
    /** Restaurants: only show times with at least this many seats left. */
    party_size?: number;
  }) => {
    const qs = new URLSearchParams({ provider_id: params.provider_id });
    if (params.professional_id) qs.set('professional_id', params.professional_id);
    if (params.service_id) qs.set('service_id', params.service_id);
    if (params.date) qs.set('date', params.date);
    if (params.date_gte) qs.set('date_gte', params.date_gte);
    if (params.status) qs.set('status', params.status);
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.service_minutes) qs.set('service_minutes', String(params.service_minutes));
    if (params.party_size) qs.set('party_size', String(params.party_size));
    return request<{ items: SlotRecord[] }>(`/slots?${qs.toString()}`);
  },
  nextAvailable: (params: {
    provider_id: string;
    professional_id?: string;
    service_id?: string;
  }) => {
    const qs = new URLSearchParams({ provider_id: params.provider_id });
    if (params.professional_id) qs.set('professional_id', params.professional_id);
    if (params.service_id) qs.set('service_id', params.service_id);
    return request<{ slot: SlotRecord | null }>(`/slots/next-available?${qs.toString()}`);
  },
  bulkCreate: (
    items: Array<{
      provider_id: string;
      professional_id: string;
      service_id?: string | null;
      date: string;
      start_time: string;
      end_time: string;
      cutoff_minutes?: number;
      capacity?: number;
      status?: string;
    }>,
  ) =>
    request<{ count: number; skippedCount?: number }>('/slots/bulk', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),
  update: (id: string, data: Partial<SlotRecord>) =>
    request<SlotRecord>(`/slots/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  delete: (id: string) =>
    request<{ success: boolean }>(`/slots/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};

// ── Bookings API ──

/** P1: mint an intent-time idempotency key (UUID with a safe fallback). */
export function newIdempotencyKey(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // fall through to manual key
  }
  return `bk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

async function createBookingWithRetry(
  data: Partial<BookingRecord> & {
    provider_id: string;
    date: string;
    start_time: string;
    end_time: string;
  },
  idempotencyKey?: string,
): Promise<BookingRecord> {
  const headers: Record<string, string> = idempotencyKey
    ? { 'Idempotency-Key': idempotencyKey }
    : {};
  const attempt = () =>
    request<BookingRecord>('/bookings', {
      method: 'POST',
      headers,
      body: JSON.stringify(data),
    });
  try {
    return await attempt();
  } catch (err) {
    // P1: retry once with the SAME key on network failure/timeout/5xx — if the
    // first attempt actually landed, the server replays the original booking.
    const retryable = Boolean(idempotencyKey) && (!(err instanceof ApiError) || err.status >= 500);
    if (!retryable) throw err;
    return attempt();
  }
}

export const bookingsApi = {
  stats: (providerId: string) =>
    request<{
      todayCount: number;
      upcomingCount: number;
      pendingCount: number;
      revenue: number;
      todaySchedule: BookingRecord[];
    }>(`/bookings/stats?provider_id=${encodeURIComponent(providerId)}`),
  list: (params?: {
    provider_id?: string;
    customer_id?: string;
    tab?: string;
    status?: string;
    date?: string;
    date_gte?: string;
    date_lte?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.provider_id) qs.set('provider_id', params.provider_id);
    if (params?.customer_id) qs.set('customer_id', params.customer_id);
    if (params?.tab) qs.set('tab', params.tab);
    if (params?.status) qs.set('status', params.status);
    if (params?.date) qs.set('date', params.date);
    if (params?.date_gte) qs.set('date_gte', params.date_gte);
    if (params?.date_lte) qs.set('date_lte', params.date_lte);
    if (params?.limit) qs.set('limit', String(params.limit));
    const q = qs.toString();
    return request<{ items: BookingRecord[] }>(`/bookings${q ? `?${q}` : ''}`);
  },
  create: (
    data: Partial<BookingRecord> & { provider_id: string; date: string; start_time: string; end_time: string },
    opts?: { idempotencyKey?: string },
  ) => createBookingWithRetry(data, opts?.idempotencyKey),
  bulkCreate: (data: {
    provider_id: string;
    series_id?: string;
    items: Array<{
      service_id?: string | null;
      service_name: string;
      professional_id?: string | null;
      professional_name?: string | null;
      customer_name: string;
      customer_email?: string;
      customer_phone?: string;
      date: string;
      start_time: string;
      end_time: string;
      price?: number | null;
      notes?: string;
      status?: 'pending' | 'confirmed';
    }>;
    /** Category details shared by every occurrence (validated like single bookings). */
    metadata?: Record<string, unknown>;
  }) =>
    request<{
      series_id: string;
      created: BookingRecord[];
      skipped: Array<{ date: string; start_time: string; reason: string }>;
      createdCount: number;
      skippedCount: number;
    }>('/bookings/bulk', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  report: (params: { provider_id: string; from?: string; to?: string }) => {
    const qs = new URLSearchParams({ provider_id: params.provider_id });
    if (params.from) qs.set('from', params.from);
    if (params.to) qs.set('to', params.to);
    return request<BookingReport>(`/bookings/report?${qs.toString()}`);
  },
  exportCsv: (params: {
    provider_id: string;
    from?: string;
    to?: string;
    section?: 'bookings' | 'clients';
  }) => {
    const qs = new URLSearchParams({ provider_id: params.provider_id });
    if (params.from) qs.set('from', params.from);
    if (params.to) qs.set('to', params.to);
    if (params.section) qs.set('section', params.section);
    return requestBlob(`/bookings/report/export?${qs.toString()}`);
  },
  update: (id: string, data: Partial<BookingRecord>) =>
    request<BookingRecord>(`/bookings/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  sendReminder: (id: string) =>
    request<BookingRecord>(`/bookings/${encodeURIComponent(id)}/remind`, {
      method: 'POST',
    }),
  ackToday: (providerId: string) =>
    request<{ success: boolean; acked: number }>('/bookings/ack-today', {
      method: 'POST',
      body: JSON.stringify({ provider_id: providerId }),
    }),
  resolveBooking: (params: { token?: string; booking_id?: string }) => {
    const qs = new URLSearchParams();
    if (params.token) qs.set('token', params.token);
    if (params.booking_id) qs.set('booking_id', params.booking_id);
    return request<{ booking: BookingRecord }>(`/bookings/resolve?${qs.toString()}`);
  },
  reschedule: (id: string, data: { slot_id: string; token?: string }) =>
    request<BookingRecord>(`/bookings/${encodeURIComponent(id)}/reschedule`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  cancelWithToken: (id: string, token: string) =>
    request<BookingRecord>(`/bookings/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'cancelled', token }),
    }),
  confirmAttendance: (id: string) =>
    request<BookingRecord>(`/bookings/${encodeURIComponent(id)}/confirm`, { method: 'POST' }),
  markArrived: (id: string) =>
    request<BookingRecord>(`/bookings/${encodeURIComponent(id)}/arrived`, { method: 'POST' }),
  reportIssue: (id: string, data: { detail?: string; token?: string }) =>
    request<{ success: boolean }>(`/bookings/${encodeURIComponent(id)}/report-issue`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  joinWaitlist: (data: {
    provider_id: string;
    email: string;
    date_from: string;
    date_to: string;
    service_id?: string;
  }) =>
    request<{ success: boolean; id: string }>('/bookings/waitlist', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  listIncidents: () => request<{ items: unknown[] }>('/bookings/incidents'),
};

// ── Venue Events API (Sport Facilities: tournaments & open play) ──
export const venueEventsApi = {
  list: (providerId: string) =>
    request<{ items: VenueEventRecord[] }>(
      `/venue-events?provider_id=${encodeURIComponent(providerId)}`,
    ),
  create: (data: {
    provider_id: string;
    name: string;
    date: string;
    start_time: string;
    end_time: string;
    court_ids?: string[];
    court_labels?: string[];
    capacity?: number;
    price?: number | null;
    notes?: string;
  }) =>
    request<VenueEventRecord>('/venue-events', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: Partial<VenueEventRecord> & { status?: string }) =>
    request<VenueEventRecord>(`/venue-events/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  signup: (id: string) =>
    request<{ signup_id: string; booking: BookingRecord }>(
      `/venue-events/${encodeURIComponent(id)}/signup`,
      { method: 'POST' },
    ),
};

// ── Audit API ──
export const auditApi = {
  list: (params?: { entity?: string; action?: string; search?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.entity) qs.set('entity', params.entity);
    if (params?.action) qs.set('action', params.action);
    if (params?.search) qs.set('search', params.search);
    if (params?.limit) qs.set('limit', String(params.limit));
    const q = qs.toString();
    return request<{ items: AuditLogRecord[] }>(`/audit${q ? `?${q}` : ''}`);
  },
};

// ── Master Platform API ──
export interface MasterStats {
  totalProviders: number;
  publishedProviders: number;
  activeProviders: number;
  totalProfessionals: number;
  totalServices: number;
  totalUsers: number;
  totalBookings: number;
  todayBookings: number;
  openSlots: number;
  completedRevenue: number;
}

export interface MasterProviderItem {
  id: string;
  name: string;
  category: string;
  templateId?: string;
  city: string;
  status: string;
  isActive: boolean;
  billingTier: string;
  phone: string;
  email: string;
  street: string;
  vatNumber: string;
  registrationNumber: string;
  primaryContactName: string;
  ownerEmail: string;
  ownerFullName: string;
  serviceCount: number;
  professionalCount: number;
  bookingCount: number;
  slotCount: number;
  createdAt: string;
}

export const masterApi = {
  stats: () => request<MasterStats>('/master/stats'),
  listProviders: () => request<{ items: MasterProviderItem[] }>('/master/providers'),
  onboardProvider: (data: {
    name: string;
    category: string;
    city: string;
    phone?: string;
    street?: string;
    billingTier?: string;
    vatNumber?: string;
    registrationNumber?: string;
    primaryContactName?: string;
    adminEmail: string;
    adminFirstName: string;
    adminSurname: string;
  }) =>
    request<{
      success: boolean;
      providerId: string;
      message: string;
      temporaryPassword: string;
    }>('/master/providers', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  toggleProviderStatus: (id: string, isActive: boolean) =>
    request<{ success: boolean; isActive: boolean; message: string }>(
      `/master/providers/${encodeURIComponent(id)}/status`,
      {
        method: 'PATCH',
        body: JSON.stringify({ isActive }),
      },
    ),
  updateProviderCategory: (id: string, category: string) =>
    request<{ success: boolean; category: string; templateId: string; message: string }>(
      `/master/providers/${encodeURIComponent(id)}/category`,
      {
        method: 'PATCH',
        body: JSON.stringify({ category, template_id: category }),
      },
    ),
  impersonate: async (providerId: string) => {
    const res = await request<{
      success: boolean;
      token?: string;
      providerId?: string;
      message: string;
    }>(`/master/impersonate/${encodeURIComponent(providerId)}`, { method: 'POST' });
    if (res.token) setAuthBearerToken(res.token);
    return res;
  },
  demoLogin: async (
    emailOrPayload: string | { email?: string; providerId?: string },
  ) => {
    const payload =
      typeof emailOrPayload === 'string' ? { email: emailOrPayload } : emailOrPayload;
    const res = await request<{
      success: boolean;
      token?: string;
      providerId?: string | null;
      message: string;
    }>('/master/demo-login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.token) setAuthBearerToken(res.token);
    return res;
  },
  stopImpersonation: async () => {
    const res = await request<{
      success: boolean;
      token?: string;
      message: string;
    }>('/master/stop-impersonation', {
      method: 'POST',
    });
    if (res.token) setAuthBearerToken(res.token);
    return res;
  },
  listUsers: (params?: { search?: string; role?: string }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.role) qs.set('role', params.role);
    const q = qs.toString();
    return request<{ items: MasterUserItem[] }>(`/master/users${q ? `?${q}` : ''}`);
  },
  blockUser: (id: string, isBlocked: boolean, reason?: string) =>
    request<{ success: boolean; isBlocked: boolean; message: string }>(
      `/master/users/${encodeURIComponent(id)}/block`,
      {
        method: 'PATCH',
        body: JSON.stringify({ isBlocked, reason }),
      },
    ),
  deleteUser: (id: string) =>
    request<{ success: boolean; message: string }>(`/master/users/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  listTickets: (status?: 'open' | 'resolved') => {
    const q = status ? `?status=${encodeURIComponent(status)}` : '';
    return request<{ items: SupportTicketRecord[] }>(`/master/tickets${q}`);
  },
  resolveTicket: (id: string, status: 'open' | 'resolved' = 'resolved') =>
    request<{ success: boolean; status: string; message: string }>(
      `/master/tickets/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      },
    ),
};

// ── Support, Reviews & Notifications APIs ──
export const supportApi = {
  createTicket: (data: {
    type?: 'booking' | 'business' | 'business_application' | 'privacy' | 'safety' | 'report_user';
    name?: string;
    email: string;
    message: string;
    provider_id?: string;
    target_user_id?: string;
    booking_id?: string;
  }) =>
    request<{ success: boolean; ticketId: string; message: string }>('/support/tickets', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};

export const reviewsApi = {
  list: (providerId: string) =>
    request<{ items: ReviewRecord[]; count: number; average: number }>(
      `/reviews?provider_id=${encodeURIComponent(providerId)}`,
    ),
  mine: () => request<{ items: ReviewRecord[] }>('/reviews/mine'),
  create: (data: { provider_id: string; booking_id: string; rating: number; comment?: string }) =>
    request<ReviewRecord>('/reviews', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  reply: (id: string, reply: string) =>
    request<ReviewRecord>(`/reviews/${encodeURIComponent(id)}/reply`, {
      method: 'PATCH',
      body: JSON.stringify({ reply }),
    }),
  setStatus: (id: string, status: 'pending' | 'published' | 'hidden' | 'declined') =>
    request<ReviewRecord>(`/reviews/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
};

export const notificationsApi = {
  list: () => request<{ items: NotificationRecord[]; unreadCount: number }>('/notifications'),
  markRead: (data: { ids?: string[]; all?: boolean }) =>
    request<{ success: boolean }>('/notifications/read', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  registerPushToken: (token: string, platform: 'ios' | 'android' | 'web' | 'unknown' = 'unknown') =>
    request<{ success: boolean }>('/notifications/push-tokens', {
      method: 'POST',
      body: JSON.stringify({ token, platform }),
    }),
  deletePushToken: (token: string) =>
    request<{ success: boolean }>('/notifications/push-tokens', {
      method: 'DELETE',
      body: JSON.stringify({ token }),
    }),
  webPushPublicKey: () =>
    request<{ publicKey: string | null }>('/notifications/web-push/public-key'),
  subscribeWebPush: (data: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
    request<{ success: boolean }>('/notifications/web-push', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  unsubscribeWebPush: (endpoint: string) =>
    request<{ success: boolean }>('/notifications/web-push', {
      method: 'DELETE',
      body: JSON.stringify({ endpoint }),
    }),
};

// ── File Upload Helper ──
async function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
}

async function optimizeImageDataUrl(rawDataUrl: string, mimeType: string): Promise<string> {
  if (
    typeof document === 'undefined' ||
    typeof Image === 'undefined' ||
    mimeType.includes('svg')
  ) {
    return rawDataUrl;
  }

  return new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const MAX_DIM = 1600;
        let { width, height } = img;
        if (!width || !height) {
          resolve(rawDataUrl);
          return;
        }
        const needsResize = width > MAX_DIM || height > MAX_DIM;
        const isLargePayload = rawDataUrl.length > 750 * 1024;
        const isStandardMime =
          mimeType === 'image/jpeg' ||
          mimeType === 'image/png' ||
          mimeType === 'image/webp';

        if (!needsResize && !isLargePayload && isStandardMime) {
          resolve(rawDataUrl);
          return;
        }

        if (needsResize) {
          const ratio = Math.min(MAX_DIM / width, MAX_DIM / height);
          width = Math.max(1, Math.round(width * ratio));
          height = Math.max(1, Math.round(height * ratio));
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawDataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const targetMime =
          mimeType === 'image/png' && !isLargePayload ? 'image/png' : 'image/jpeg';
        const compressed = canvas.toDataURL(targetMime, 0.84);
        if (compressed && compressed.startsWith('data:image/')) {
          resolve(compressed);
          return;
        }
        resolve(rawDataUrl);
      } catch {
        resolve(rawDataUrl);
      }
    };
    img.onerror = () => resolve(rawDataUrl);
    img.src = rawDataUrl;
  });
}

export const uploadsApi = {
  uploadFile: async (file: File): Promise<{ file_url: string }> => {
    const rawDataUrl = await readFileAsDataUrl(file);
    const dataUrl = await optimizeImageDataUrl(rawDataUrl, (file.type || '').toLowerCase());
    return request<{ file_url: string }>('/uploads', {
      method: 'POST',
      body: JSON.stringify({ dataUrl }),
    });
  },
};
