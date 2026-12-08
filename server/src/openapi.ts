/**
 * OpenAPI 3.1 Specification Builder
 * ---------------------------------
 * Machine-readable API contract served at GET /api/openapi.json and /api/v1/openapi.json.
 */

export function buildOpenApiDocument() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'BookIt! Enterprise API',
      version: '1.0.0',
      description:
        'Multi-tenant South African appointment booking, professional scheduling, and business management platform API.',
    },
    servers: [
      { url: '/api/v1', description: 'Versioned v1 API' },
      { url: '/api', description: 'Default API' },
    ],
    paths: {
      '/health': {
        get: {
          summary: 'Deep health check (PostgreSQL, Redis, SSE, memory)',
          responses: { '200': { description: 'Healthy' }, '503': { description: 'Degraded' } },
        },
      },
      '/auth/login': {
        post: {
          summary: 'Authenticate user and issue httpOnly session cookie',
          responses: { '200': { description: 'Authenticated' }, '401': { description: 'Invalid credentials' } },
        },
      },
      '/auth/register': {
        post: {
          summary: 'Register new customer or business owner account',
          responses: { '201': { description: 'Account created' }, '409': { description: 'Duplicate email' } },
        },
      },
      '/auth/session': {
        get: {
          summary: 'Anonymous-safe session probe for SPA boot',
          responses: { '200': { description: 'Session status' } },
        },
      },
      '/auth/me': {
        get: {
          summary: 'Current authenticated user profile & provider context',
          responses: { '200': { description: 'CurrentUser' }, '401': { description: 'Unauthenticated' } },
        },
      },
      '/auth/account': {
        delete: {
          summary: 'Permanently delete user account, cancel upcoming bookings, release slots, and scrub PII (Apple 5.1.1(v) & Google Play)',
          responses: { '200': { description: 'Account deleted' }, '400': { description: 'Invalid password' }, '409': { description: 'Active business bookings conflict' } },
        },
      },
      '/auth/reset-password': {
        post: {
          summary: 'Complete token-based password reset',
          responses: { '200': { description: 'Password reset' }, '400': { description: 'Invalid or expired token' } },
        },
      },
      '/providers/{id}/report': {
        post: {
          summary: 'Report a business listing for Trust & Safety moderation (Apple Guideline 1.2 & Google Play UGC)',
          responses: { '201': { description: 'Report logged' }, '404': { description: 'Business not found' } },
        },
      },
      '/providers': {
        get: {
          summary: 'List published South African service providers with search & category filters',
          responses: { '200': { description: 'Paginated ProviderRecord list' } },
        },
        post: {
          summary: 'Create a new business provider profile',
          responses: { '201': { description: 'Created ProviderRecord' } },
        },
      },
      '/providers/mine': {
        get: {
          summary: 'Fetch the authenticated user’s business provider profile',
          responses: { '200': { description: 'ProviderRecord or null' } },
        },
      },
      '/providers/{id}': {
        get: {
          summary: 'Get public business profile by ID',
          responses: { '200': { description: 'ProviderRecord' }, '404': { description: 'Not found' } },
        },
        patch: {
          summary: 'Update business profile, working hours, or visibility status',
          responses: { '200': { description: 'Updated ProviderRecord' }, '403': { description: 'Access denied' } },
        },
      },
      '/services': {
        get: {
          summary: 'List bookable services for a provider',
          responses: { '200': { description: 'Paginated ServiceRecord list' } },
        },
        post: {
          summary: 'Create a bookable service (owner/manager only)',
          responses: { '201': { description: 'Created ServiceRecord' }, '403': { description: 'Access denied' } },
        },
      },
      '/professionals': {
        get: {
          summary: 'List professionals for a provider',
          responses: { '200': { description: 'Paginated ProfessionalRecord list' } },
        },
        post: {
          summary: 'Add a professional team member (owner/manager only)',
          responses: { '201': { description: 'Created ProfessionalRecord' }, '403': { description: 'Access denied' } },
        },
      },
      '/slots': {
        get: {
          summary: 'List availability time slots for a provider',
          responses: { '200': { description: 'Paginated SlotRecord list' } },
        },
        post: {
          summary: 'Create a single non-overlapping time slot',
          responses: { '201': { description: 'Created SlotRecord' }, '409': { description: 'Slot overlap' } },
        },
      },
      '/slots/bulk': {
        post: {
          summary: 'Bulk-generate non-overlapping availability slots across weeks',
          responses: { '201': { description: 'Created count & skipped overlap count' } },
        },
      },
      '/bookings': {
        get: {
          summary: 'List customer or provider bookings',
          responses: { '200': { description: 'Paginated BookingRecord list' } },
        },
        post: {
          summary: 'Atomically reserve an open slot and create a booking (Idempotency-Key header replays retries; server-side price authority; customer confirmation enqueued in-transaction)',
          responses: { '201': { description: 'Created BookingRecord' }, '200': { description: 'Idempotent replay of the original booking' }, '409': { description: 'Slot already taken' } },
        },
      },
      '/bookings/resolve': {
        get: {
          summary: 'Resolve a booking via signed manage-link token (no session) or session ownership',
          responses: { '200': { description: 'BookingRecord' }, '401': { description: 'Invalid or expired link' } },
        },
      },
      '/bookings/{id}/reschedule': {
        post: {
          summary: 'Atomic slot swap — claim new slot and release old in one transaction; session or signed-link auth; idempotent retry',
          responses: { '200': { description: 'Updated BookingRecord' }, '409': { description: 'Target slot taken or booking not upcoming' } },
        },
      },
      '/bookings/{id}': {
        patch: {
          summary: 'Update booking status/notes; customers may cancel their own; signed manage-link may cancel without a session',
          responses: { '200': { description: 'Updated BookingRecord' }, '403': { description: 'Access denied' } },
        },
      },
      '/bookings/ack-today': {
        post: {
          summary: 'Implicit provider acknowledgment of today\'s bookings (feeds no-show guard & escalation)',
          responses: { '200': { description: 'Acknowledged count' }, '403': { description: 'Access denied' } },
        },
      },
      '/bookings/{id}/remind': {
        post: {
          summary: 'Send an appointment reminder to the customer (provider staff only)',
          responses: { '200': { description: 'Updated BookingRecord' } },
        },
      },
      '/slots/next-available': {
        get: {
          summary: 'Earliest bookable slot for a provider (cutoff-aware, read-only)',
          responses: { '200': { description: '{ slot: SlotRecord | null }' } },
        },
      },
      '/auth/otp/send': {
        post: {
          summary: 'Send a 6-digit email verification code for passwordless guest booking (3/hour per email)',
          responses: { '200': { description: 'Code sent' }, '429': { description: 'Rate limited' }, '503': { description: 'Email channel unavailable' } },
        },
      },
      '/auth/otp/verify': {
        post: {
          summary: 'Verify an email code — creates the verified account if new and mints a session (verification = registration = login)',
          responses: { '200': { description: 'CurrentUser + token' }, '400': { description: 'Invalid, expired, or too many attempts' } },
        },
      },
      '/auth/forgot-password': {
        post: {
          summary: 'Request password recovery — emails a 1-hour reset link when the account exists',
          responses: { '200': { description: 'Generic recovery response (anti-enumeration)' } },
        },
      },
      '/bookings/stats': {
        get: {
          summary: 'Provider dashboard KPI statistics and today schedule',
          responses: { '200': { description: 'Provider KPI summary' } },
        },
      },
      '/audit': {
        get: {
          summary: 'Immutable audit trail with POPIA IP redaction',
          responses: { '200': { description: 'Paginated AuditLogRecord list' } },
        },
      },
      '/master/stats': {
        get: {
          summary: 'Cross-tenant platform KPIs (30s TTL cached)',
          responses: { '200': { description: 'MasterStats' } },
        },
      },
    },
  };
}
