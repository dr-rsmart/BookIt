/**
 * Professional (Team) Routes (/api/professionals)
 * -----------------------------------------------
 * Manage bookable professionals / staff members for a provider.
 */

import { Router, type Request, type Response } from 'express';
import bcrypt from 'bcryptjs';
import { Prisma } from '@prisma/client';
import prisma from '../prisma.js';
import { logger } from '../logger.js';
import { requireAuth, optionalAuth, invalidateLiveRoleCache } from '../middleware/auth.js';
import { serializeProfessional } from '../serializers.js';
import { logAudit, getClientIp, computeChanges } from '../audit.js';
import { broadcastEvent, disconnectUserClients } from '../sse.js';
import { canManageProvider, isBusinessStaff } from '../tenantPolicy.js';
import { generateTemporaryPassword } from '../passwords.js';
import { resolveStaffLink, EMAIL_BELONGS_TO_ANOTHER_ACCOUNT } from '../staffAccounts.js';
import { parsePagination, setPageHeaders } from '../pagination.js';
import { badRequest, notFound, accessDenied, internalError, sendError } from '../errorResponse.js';

const router = Router();

const MIN_STAFF_PASSWORD_LENGTH = 8;

/** Owner-chosen staff password (validated) or null when none was supplied. */
function chosenStaffPassword(body: Record<string, unknown>): { value: string | null; error?: string } {
  if (body.password === undefined || body.password === null || body.password === '') {
    return { value: null };
  }
  const value = String(body.password);
  if (value.length < MIN_STAFF_PASSWORD_LENGTH) {
    return { value: null, error: `Staff passwords must be at least ${MIN_STAFF_PASSWORD_LENGTH} characters.` };
  }
  return { value };
}

/** Logs and rejects an attempt to link/manage an account outside this business's staff. */
function refuseForeignAccount(
  req: Request,
  res: Response,
  providerId: string,
  email: string,
  reason: string,
) {
  const authUser = req.authUser!;
  logAudit({
    entity: 'User',
    entityId: email,
    action: 'staff_link_refused',
    actorId: authUser.id,
    actorEmail: authUser.email,
    actorRole: authUser.role,
    ipAddress: getClientIp(req),
    providerId,
    justification: `Refused staff login link for ${email}: ${reason}`,
  });
  return sendError(res, 409, reason, { code: EMAIL_BELONGS_TO_ANOTHER_ACCOUNT, field: 'email' });
}

/** Looks up the account behind an email and applies the staff-link policy for a business. */
async function resolveLinkForEmail(email: string, providerId: string) {
  const [existingUser, provider] = await Promise.all([
    prisma.user.findUnique({
      where: { email },
      select: { id: true, role: true, providerId: true },
    }),
    prisma.provider.findUnique({ where: { id: providerId }, select: { ownerUserId: true } }),
  ]);
  return resolveStaffLink(existingUser, { providerId, ownerUserId: provider?.ownerUserId });
}

// ── GET /api/professionals ──
router.get('/', optionalAuth, async (req, res) => {
  try {
    const providerId = (req.query.provider_id || req.query.providerId) as string | undefined;
    const activeParam = req.query.active as string | undefined;
    const meta = parsePagination(req, { defaultLimit: 100, maxLimit: 300 });

    if (isBusinessStaff(req.authUser)) {
      if (providerId && providerId !== req.authUser!.providerId) {
        return accessDenied(
          res,
          'Business accounts cannot view team members of other businesses.',
        );
      }
    }

    const where: Prisma.ProfessionalWhereInput = {};
    if (isBusinessStaff(req.authUser)) {
      where.providerId = req.authUser!.providerId!;
    } else if (providerId) {
      where.providerId = providerId;
    }
    if (activeParam === 'true') where.active = true;
    else if (activeParam === 'false') where.active = false;

    const [professionals, total] = await Promise.all([
      prisma.professional.findMany({
        where,
        orderBy: { name: 'asc' },
        take: meta.limit,
        skip: meta.offset,
      }),
      prisma.professional.count({ where }),
    ]);

    const emails = professionals
      .map((p) => (p.email ? p.email.toLowerCase().trim() : null))
      .filter(Boolean) as string[];

    const matchingUsers =
      emails.length > 0
        ? await prisma.user.findMany({
            where: { email: { in: emails, mode: 'insensitive' } },
            select: { email: true, role: true },
          })
        : [];
    const userRoleByEmail = new Map(matchingUsers.map((u) => [u.email.toLowerCase(), u.role]));

    const serializedItems = professionals.map((p) => {
      const emailLower = p.email ? p.email.toLowerCase().trim() : null;
      const role = emailLower ? userRoleByEmail.get(emailLower) : undefined;
      return serializeProfessional(p, {
        has_login: Boolean(role),
        login_role: role || null,
      });
    });

    setPageHeaders(res, total, meta);
    return res.json({
      items: serializedItems,
      total,
      limit: meta.limit,
      offset: meta.offset,
    });
  } catch (err) {
    logger.error({ err }, '[professionals] List error:');
    return internalError(res, 'listing professionals');
  }
});

// ── POST /api/professionals ──
router.post('/', requireAuth, async (req, res) => {
  try {
    const authUser = req.authUser!;
    const body = req.body || {};
    const providerId = String(body.provider_id || body.providerId || authUser.providerId || '').trim();
    const name = String(body.name || '').trim();

    if (!providerId || !name) {
      return badRequest(res, 'Provider ID and professional name are required.');
    }

    if (!(await canManageProvider(authUser, providerId))) {
      return accessDenied(res, 'You do not have permission to add professionals for this business.');
    }

    const email = body.email ? String(body.email).toLowerCase().trim() : null;
    const chosen = chosenStaffPassword(body);
    if (chosen.error) return badRequest(res, chosen.error);

    // WS1: decide the staff-login outcome BEFORE writing anything, so a refused
    // email never leaves a half-created professional behind.
    const link = email ? await resolveLinkForEmail(email, providerId) : null;
    if (email && link?.action === 'refuse') {
      return refuseForeignAccount(req, res, providerId, email, link.reason);
    }
    if (link && link.action !== 'create' && chosen.value !== null) {
      return badRequest(
        res,
        'This email already has a login — its password cannot be set here. Use "Reset password" for staff accounts.',
      );
    }

    const created = await prisma.professional.create({
      data: {
        providerId,
        name,
        email,
        title: String(body.title || ''),
        bio: String(body.bio || ''),
        photoUrl: String(body.photo_url ?? body.photoUrl ?? ''),
        serviceIds: Array.isArray(body.service_ids)
          ? body.service_ids.map(String)
          : Array.isArray(body.serviceIds)
            ? body.serviceIds.map(String)
            : [],
        active: body.active !== false,
      },
    });

    let userRole: string | null = null;
    let temporaryPassword: string | null = null;
    if (email && link) {
      const role = body.role === 'manager' ? 'manager' : 'employee';

      if (link.action === 'create') {
        temporaryPassword = chosen.value ? null : generateTemporaryPassword();
        const passwordHash = await bcrypt.hash(chosen.value ?? temporaryPassword!, 10);
        await prisma.user.create({
          data: {
            email,
            fullName: name,
            phone: body.phone ? String(body.phone).trim() : null,
            role,
            provider: { connect: { id: providerId } },
            passwordHash,
            mustChangePassword: true,
          },
        });
      } else if (link.action === 'manage') {
        // Already this business's staff: only the access role may change here.
        // Passwords are rotated exclusively via the audited reset-password endpoint.
        await prisma.user.update({ where: { id: link.userId }, data: { role } });
        invalidateLiveRoleCache(link.userId);
      }
      // link-only (owner/admin listing themselves): account is never modified.
      userRole = link.action === 'link-only' ? link.role : role;

      logAudit({
        entity: 'User',
        entityId: email,
        action: 'provision_staff_login',
        actorId: authUser.id,
        actorEmail: authUser.email,
        actorRole: authUser.role,
        ipAddress: getClientIp(req),
        providerId,
        justification: `Provisioned staff login account for ${name} (${role})`,
      });
    }

    // ── Bidirectional Service Synchronization ──
    const assignedServiceIds = created.serviceIds;
    if (assignedServiceIds && assignedServiceIds.length > 0) {
      const allServices = await prisma.service.findMany({ where: { providerId } });
      for (const s of allServices) {
        const shouldHave = assignedServiceIds.includes(s.id);
        const currentPros = s.professionalIds || [];
        const hasNow = currentPros.includes(created.id);
        if (shouldHave && !hasNow) {
          await prisma.service.update({
            where: { id: s.id },
            data: { professionalIds: [...currentPros, created.id] },
          });
        }
      }
    }

    const serialized = serializeProfessional(created, {
      has_login: Boolean(userRole),
      login_role: userRole,
    });

    logAudit({
      entity: 'Professional',
      entityId: created.id,
      action: 'create',
      actorId: authUser.id,
      actorEmail: authUser.email,
      actorRole: authUser.role,
      ipAddress: getClientIp(req),
      providerId,
      justification: `Added professional "${created.name}"`,
    });

    broadcastEvent('professional:created', { professional: serialized }, { providerId });
    // The one-time password is returned ONLY to the provisioning user, never broadcast.
    return res
      .status(201)
      .json(temporaryPassword ? { ...serialized, temporary_password: temporaryPassword } : serialized);
  } catch (err) {
    logger.error({ err }, '[professionals] Create error:');
    return internalError(res, 'creating professional');
  }
});

// ── PUT & PATCH /api/professionals/:id ──
async function handleUpdateProfessional(req: Request, res: Response) {
  try {
    const authUser = req.authUser!;
    const id = String(req.params.id);
    const existing = await prisma.professional.findUnique({ where: { id } });
    if (!existing) return notFound(res, 'Professional');

    if (!(await canManageProvider(authUser, existing.providerId))) {
      return accessDenied(res, 'You do not have permission to update this professional.');
    }

    const body = req.body || {};
    const data: Prisma.ProfessionalUpdateInput = {};

    if (body.name !== undefined) data.name = String(body.name).trim();
    if (body.email !== undefined) {
      data.email = body.email ? String(body.email).toLowerCase().trim() : null;
    }
    if (body.title !== undefined) data.title = String(body.title);
    if (body.bio !== undefined) data.bio = String(body.bio);
    if (body.photo_url !== undefined || body.photoUrl !== undefined) {
      data.photoUrl = String(body.photo_url ?? body.photoUrl ?? '');
    }
    if (body.service_ids !== undefined || body.serviceIds !== undefined) {
      const ids = body.service_ids ?? body.serviceIds;
      data.serviceIds = Array.isArray(ids) ? ids.map(String) : [];
    }
    if (body.active !== undefined) {
      data.active = Boolean(body.active);
    }

    const chosen = chosenStaffPassword(body);
    if (chosen.error) return badRequest(res, chosen.error);

    // Staff-login sync only runs when the request touches login fields — a plain
    // availability toggle ({ active }) must never provision or modify accounts.
    const nextEmail = (
      data.email !== undefined ? (data.email as string | null) || '' : existing.email || ''
    )
      .toLowerCase()
      .trim();
    const touchesLogin =
      body.email !== undefined || body.role !== undefined || chosen.value !== null;

    // WS1: resolve (and possibly refuse) BEFORE persisting the professional update.
    let link: ReturnType<typeof resolveStaffLink> | null = null;
    if (nextEmail && touchesLogin) {
      link = await resolveLinkForEmail(nextEmail, existing.providerId);
      if (link.action === 'refuse') {
        return refuseForeignAccount(req, res, existing.providerId, nextEmail, link.reason);
      }
      if (link.action !== 'create' && chosen.value !== null) {
        return badRequest(
          res,
          'This email already has a login — its password cannot be set here. Use "Reset password" for staff accounts.',
        );
      }
    }

    const updated = await prisma.professional.update({
      where: { id },
      data,
    });

    let userRole: string | null = null;
    let temporaryPassword: string | null = null;

    if (nextEmail && link) {
      const role = body.role === 'manager' ? 'manager' : 'employee';

      if (link.action === 'create') {
        temporaryPassword = chosen.value ? null : generateTemporaryPassword();
        const passwordHash = await bcrypt.hash(chosen.value ?? temporaryPassword!, 10);
        await prisma.user.create({
          data: {
            email: nextEmail,
            fullName: updated.name,
            phone: body.phone ? String(body.phone).trim() : null,
            role,
            provider: { connect: { id: updated.providerId } },
            passwordHash,
            mustChangePassword: true,
          },
        });
      } else if (link.action === 'manage' && body.role !== undefined && link.role !== role) {
        await prisma.user.update({ where: { id: link.userId }, data: { role } });
        invalidateLiveRoleCache(link.userId);
      }
      userRole =
        link.action === 'create'
          ? role
          : link.action === 'manage'
            ? body.role !== undefined
              ? role
              : link.role
            : link.action === 'link-only'
              ? link.role
              : null;
    }

    if (nextEmail && link && link.action !== 'link-only' && userRole) {
      const targetEmail = nextEmail;
      logAudit({
        entity: 'User',
        entityId: targetEmail,
        action: 'update_staff_login',
        actorId: authUser.id,
        actorEmail: authUser.email,
        actorRole: authUser.role,
        ipAddress: getClientIp(req),
        providerId: updated.providerId,
        justification: `Updated staff login account for ${updated.name} (${userRole})`,
      });
    }

    // ── Bidirectional Service Synchronization ──
    if (data.serviceIds !== undefined) {
      const assignedServiceIds = Array.isArray(data.serviceIds) ? data.serviceIds : [];
      const allServices = await prisma.service.findMany({ where: { providerId: updated.providerId } });
      for (const s of allServices) {
        const shouldHave = assignedServiceIds.includes(s.id);
        const currentPros = s.professionalIds || [];
        const hasNow = currentPros.includes(updated.id);
        if (shouldHave && !hasNow) {
          await prisma.service.update({
            where: { id: s.id },
            data: { professionalIds: [...currentPros, updated.id] },
          });
        } else if (!shouldHave && hasNow) {
          await prisma.service.update({
            where: { id: s.id },
            data: { professionalIds: currentPros.filter((pid) => pid !== updated.id) },
          });
        }
      }
    }

    const beforeObj = serializeProfessional(existing) as unknown as Record<string, unknown>;
    const afterObj = serializeProfessional(updated, {
      has_login: Boolean(userRole),
      login_role: userRole,
    }) as unknown as Record<string, unknown>;

    logAudit({
      entity: 'Professional',
      entityId: updated.id,
      action: 'update',
      actorId: authUser.id,
      actorEmail: authUser.email,
      actorRole: authUser.role,
      changes: computeChanges(beforeObj, afterObj),
      ipAddress: getClientIp(req),
      providerId: updated.providerId,
    });

    broadcastEvent(
      'professional:updated',
      { professional: afterObj },
      { providerId: updated.providerId },
    );
    // The one-time password is returned ONLY to the requesting user, never broadcast.
    return res.json(temporaryPassword ? { ...afterObj, temporary_password: temporaryPassword } : afterObj);
  } catch (err) {
    logger.error({ err }, '[professionals] Update error:');
    return internalError(res, 'updating professional');
  }
}

router.put('/:id', requireAuth, handleUpdateProfessional);
router.patch('/:id', requireAuth, handleUpdateProfessional);

// ── DELETE /api/professionals/:id ──
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const authUser = req.authUser!;
    const id = String(req.params.id);
    const existing = await prisma.professional.findUnique({ where: { id } });
    if (!existing) return notFound(res, 'Professional');

    if (!(await canManageProvider(authUser, existing.providerId))) {
      return accessDenied(res, 'You do not have permission to remove this professional.');
    }

    await prisma.professional.delete({ where: { id } });

    logAudit({
      entity: 'Professional',
      entityId: id,
      action: 'delete',
      actorId: authUser.id,
      actorEmail: authUser.email,
      actorRole: authUser.role,
      ipAddress: getClientIp(req),
      providerId: existing.providerId,
      justification: `Removed professional "${existing.name}"`,
    });

    broadcastEvent(
      'professional:deleted',
      { professionalId: id },
      { providerId: existing.providerId },
    );
    return res.json({ success: true });
  } catch (err) {
    logger.error({ err }, '[professionals] Delete error:');
    return internalError(res, 'removing professional');
  }
});

// ── POST /api/professionals/:id/reset-password ──
// Issues a NEW random one-time password for one of THIS business's own staff
// logins (employee/manager), revokes their sessions and forces a change on next
// login. Never touches customers, other tenants, admins/owners or operators.
router.post('/:id/reset-password', requireAuth, async (req, res) => {
  try {
    const authUser = req.authUser!;
    const id = String(req.params.id);
    const professional = await prisma.professional.findUnique({ where: { id } });
    if (!professional) return notFound(res, 'Professional');

    if (!(await canManageProvider(authUser, professional.providerId))) {
      return accessDenied(res, 'You do not have permission to reset passwords for this business.');
    }

    if (!professional.email) {
      return badRequest(res, 'This professional has no email address. Please add an email address first.');
    }

    const email = professional.email.toLowerCase().trim();
    const link = await resolveLinkForEmail(email, professional.providerId);
    if (link.action === 'refuse') {
      return refuseForeignAccount(req, res, professional.providerId, email, link.reason);
    }
    if (link.action === 'link-only') {
      return accessDenied(
        res,
        "Administrator and owner passwords can't be reset from Team. They can use Forgot password on the sign-in page.",
      );
    }
    if (link.action === 'create') {
      return badRequest(
        res,
        'This professional has no staff login yet. Edit them and save to create one.',
      );
    }

    const temporaryPassword = generateTemporaryPassword();
    const user = await prisma.user.update({
      where: { id: link.userId },
      data: {
        passwordHash: await bcrypt.hash(temporaryPassword, 10),
        mustChangePassword: true,
        pwdEpoch: { increment: 1 },
      },
    });

    invalidateLiveRoleCache(user.id);
    disconnectUserClients(user.id);

    logAudit({
      entity: 'User',
      entityId: user.id,
      action: 'admin_reset_password',
      actorId: authUser.id,
      actorEmail: authUser.email,
      actorRole: authUser.role,
      justification: `Issued a new one-time password for ${professional.name}`,
      ipAddress: getClientIp(req),
      providerId: professional.providerId,
    });

    return res.json({
      success: true,
      message: `A new one-time password was issued for ${professional.name}. Share it securely — it is shown only once.`,
      temporary_password: temporaryPassword,
    });
  } catch (err) {
    logger.error({ err }, '[professionals] Reset password error:');
    return internalError(res, 'resetting professional password');
  }
});

export default router;
