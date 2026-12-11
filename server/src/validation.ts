/**
 * Request Validation Schemas (Zod v4)
 */

import { z } from 'zod';
import type { Request, Response, NextFunction } from 'express';

export const loginSchema = z.object({
  email: z.string().email('Valid email is required'),
  password: z.string().min(1, 'Password is required'),
});

export const registerSchema = z.object({
  email: z.string().email('Valid email is required'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  fullName: z.string().optional(),
  phone: z.string().optional(),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().optional(),
  newPassword: z.string().min(6, 'New password must be at least 6 characters'),
});

export const deleteAccountSchema = z.object({
  password: z.string().min(1, 'Current password is required to confirm account deletion'),
  reason: z.string().max(500).optional(),
});

export const resetPasswordTokenSchema = z.object({
  token: z.string().min(16, 'Valid password reset token is required'),
  newPassword: z.string().min(6, 'New password must be at least 6 characters'),
});

export const reportProviderSchema = z.object({
  reason: z.string().min(3, 'Please provide a reason for reporting this listing').max(1000),
  category: z
    .enum(['inappropriate', 'fraudulent', 'impersonation', 'medical_safety', 'other'])
    .optional()
    .default('other'),
  reporterEmail: z.string().email().optional().or(z.literal('')),
});

export const workingHourItemSchema = z.object({
  day: z.string(),
  open: z.string(),
  close: z.string(),
  closed: z.boolean(),
});

export const providerSchema = z.object({
  name: z.string().min(1, 'Business name is required'),
  category: z.string().optional().default('Salon'),
  template_id: z.string().optional(),
  tagline: z.string().optional().default(''),
  about: z.string().optional().default(''),
  phone: z.string().optional().default(''),
  email: z.string().optional().default(''),
  website: z.string().optional().default(''),
  street: z.string().optional().default(''),
  city: z.string().optional().default(''),
  postcode: z.string().optional().default(''),
  country: z.string().optional().default('South Africa'),
  cover_image: z.string().optional().default(''),
  working_hours: z.array(workingHourItemSchema).optional(),
  resources_enabled: z.boolean().optional(),
  resources: z.array(z.object({ id: z.string(), label: z.string().min(1) })).max(100).optional(),
  addons: z.array(z.object({ id: z.string(), label: z.string().min(1), price: z.coerce.number().min(0).max(100000) })).max(50).optional(),
  seating_areas: z.array(z.string().min(1)).max(30).optional(),
  booking_buffer_minutes: z.coerce.number().int().min(0).max(240).optional(),
  reservation_duration_minutes: z.coerce.number().int().min(15).max(480).optional(),
  menu_pdf_url: z.string().optional(),
  daily_vehicle_limit: z.coerce.number().int().min(0).max(500).optional(),
  drop_off_window_start: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  drop_off_window_end: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  status: z.enum(['published', 'draft']).optional(),
});

export const serviceSchema = z.object({
  provider_id: z.string().min(1),
  name: z.string().min(1, 'Service name is required'),
  description: z.string().optional().default(''),
  duration_minutes: z.coerce.number().int().min(5).max(720).default(30),
  price: z.union([z.number(), z.string(), z.null()]).optional(),
  price_note: z.string().optional().default(''),
  professional_ids: z.array(z.string()).optional().default([]),
  kind: z.enum(['private', 'group']).optional().default('private'),
  capacity: z.coerce.number().int().min(1).max(1000).optional().default(1),
  active: z.boolean().optional().default(true),
});

export const professionalSchema = z.object({
  provider_id: z.string().min(1),
  name: z.string().min(1, 'Professional name is required'),
  email: z.string().optional(),
  title: z.string().optional().default(''),
  bio: z.string().optional().default(''),
  photo_url: z.string().optional().default(''),
  service_ids: z.array(z.string()).optional().default([]),
  active: z.boolean().optional().default(true),
});

export const slotCreateSchema = z.object({
  provider_id: z.string().min(1),
  professional_id: z.string().min(1),
  service_id: z.string().nullable().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'),
  start_time: z.string().regex(/^\d{2}:\d{2}$/, 'Start time must be HH:mm'),
  end_time: z.string().regex(/^\d{2}:\d{2}$/, 'End time must be HH:mm'),
  capacity: z.coerce.number().int().min(1).max(1000).optional().default(1),
  status: z.enum(['open', 'booked', 'blocked']).optional().default('open'),
});

export const bookingCreateSchema = z.object({
  provider_id: z.string().min(1),
  provider_name: z.string().optional(),
  service_id: z.string().nullable().optional(),
  service_name: z.string().min(1),
  professional_id: z.string().nullable().optional(),
  professional_name: z.string().nullable().optional(),
  slot_id: z.string().nullable().optional(),
  customer_id: z.string().nullable().optional(),
  customer_name: z.string().min(1, 'Customer name is required'),
  customer_email: z
    .union([z.string().email('Valid customer email is required'), z.literal('')])
    .optional()
    .default(''),
  customer_phone: z.string().optional().default(''),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  start_time: z.string().regex(/^\d{2}:\d{2}$/),
  end_time: z.string().regex(/^\d{2}:\d{2}$/),
  price: z.union([z.number(), z.string(), z.null()]).optional(),
  notes: z.string().optional().default(''),
  metadata: z
    .record(z.string(), z.unknown())
    .optional()
    .refine((v) => !v || JSON.stringify(v).length <= 8192, 'Booking metadata is too large'),
  idempotency_key: z
    .string()
    .regex(/^[A-Za-z0-9_-]{8,100}$/, 'Invalid idempotency key')
    .optional(),
  status: z
    .enum(['pending', 'confirmed', 'completed', 'cancelled', 'no_show'])
    .optional()
    .default('confirmed'),
});

export const supportTicketSchema = z.object({
  type: z
    .enum(['booking', 'business', 'business_application', 'privacy', 'safety', 'report_user'])
    .optional()
    .default('booking'),
  name: z.string().max(120).optional().default(''),
  email: z.string().email('Valid email is required'),
  message: z.string().min(3, 'Please describe your request').max(2000),
  provider_id: z.string().optional(),
  target_user_id: z.string().optional(),
  booking_id: z.string().optional(),
});

export const reviewCreateSchema = z.object({
  provider_id: z.string().min(1),
  booking_id: z.string().min(1),
  rating: z.coerce.number().int().min(1).max(5),
  comment: z.string().max(1500).optional().default(''),
});

export const reviewReplySchema = z.object({
  reply: z.string().max(1500),
});

export const reviewStatusSchema = z.object({
  status: z.enum(['pending', 'published', 'hidden', 'declined']),
});

export const bulkBookingSchema = z.object({
  provider_id: z.string().min(1),
  series_id: z.string().optional(),
  items: z
    .array(
      z.object({
        service_id: z.string().nullable().optional(),
        service_name: z.string().min(1),
        professional_id: z.string().nullable().optional(),
        professional_name: z.string().nullable().optional(),
        customer_name: z.string().min(1),
        customer_email: z.string().optional().default(''),
        customer_phone: z.string().optional().default(''),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'),
        start_time: z.string().regex(/^\d{2}:\d{2}$/, 'Start time must be HH:mm'),
        end_time: z.string().regex(/^\d{2}:\d{2}$/, 'End time must be HH:mm'),
        price: z.union([z.number(), z.string(), z.null()]).optional(),
        notes: z.string().optional().default(''),
        status: z.enum(['pending', 'confirmed']).optional().default('confirmed'),
      }),
    )
    .min(1)
    .max(52),
  metadata: z
    .record(z.string(), z.unknown())
    .optional()
    .refine((v) => !v || JSON.stringify(v).length <= 8192, 'Booking metadata is too large'),
});

export const otpSendSchema = z.object({
  email: z.string().email('Valid email is required'),
});

export const otpVerifySchema = z.object({
  email: z.string().email('Valid email is required'),
  code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'),
});

export const bookingAckSchema = z.object({
  provider_id: z.string().min(1, 'Provider ID is required'),
});

export const notificationReadSchema = z.object({
  ids: z.array(z.string()).optional(),
  all: z.boolean().optional(),
});

export const pushTokenSchema = z.object({
  token: z.string().min(10),
  platform: z.enum(['ios', 'android', 'web', 'unknown']).optional().default('unknown'),
});

export const webPushSubscribeSchema = z.object({
  endpoint: z.string().url().max(2000),
  keys: z.object({
    p256dh: z.string().min(10).max(500),
    auth: z.string().min(5).max(500),
  }),
});

export const webPushUnsubscribeSchema = z.object({
  endpoint: z.string().url().max(2000),
});

export const blockUserSchema = z.object({
  isBlocked: z.boolean(),
  reason: z.string().max(500).optional().default(''),
});

export function validate<T extends z.ZodTypeAny>(schema: T) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      const details = parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      }));
      res.status(400).json({
        error: details[0]?.message || 'Validation failed',
        code: 'VALIDATION_ERROR',
        details,
      });
      return;
    }
    req.body = parsed.data;
    next();
  };
}
