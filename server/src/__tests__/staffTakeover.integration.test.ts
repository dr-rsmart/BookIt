/**
 * Phase 1 / WS1 — Staff-account takeover regression (live API + seeded DB)
 * -----------------------------------------------------------------------
 * Before the fix, any business login could add an existing user's email as a
 * "professional" and thereby re-home that account into its business, change
 * its role, and set/reset its password. These tests pin the safe behaviour.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import bcrypt from 'bcryptjs';
import app from '../index.js';
import prisma from '../prisma.js';

let server: http.Server;
let baseUrl = '';
let adminCookie = '';
let clinicId = '';
const createdProfessionals: string[] = [];
const createdUsers: string[] = [];

async function login(email: string, password = 'Password123'): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status).toBe(200);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

async function api(method: string, path: string, body?: unknown, cookie = adminCookie) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as any;
  if (method === 'POST' && path === '/api/professionals' && json?.id) {
    createdProfessionals.push(json.id);
  }
  return { status: res.status, json };
}

async function snapshot(email: string) {
  return prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true, role: true, providerId: true, passwordHash: true, pwdEpoch: true },
  });
}

beforeAll(async () => {
  await prisma.$connect();
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
      resolve();
    });
  });
  adminCookie = await login('admin@bookit.com');
  const mine = await fetch(`${baseUrl}/api/providers/mine`, { headers: { Cookie: adminCookie } });
  clinicId = ((await mine.json()) as any).provider.id;
}, 30_000);

afterAll(async () => {
  if (createdProfessionals.length) {
    await prisma.professional.deleteMany({ where: { id: { in: createdProfessionals } } });
  }
  if (createdUsers.length) {
    await prisma.user.deleteMany({ where: { email: { in: createdUsers } } });
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await prisma.$disconnect();
});

describe('WS1 — a business cannot take over accounts via Team', () => {
  it("refuses a CUSTOMER's email and leaves their account untouched (no professional created)", async () => {
    const before = await snapshot('sipho@bookit.com');
    const countBefore = await prisma.professional.count({ where: { providerId: clinicId } });

    const res = await api('POST', '/api/professionals', {
      provider_id: clinicId,
      name: 'Hijack Attempt',
      email: 'sipho@bookit.com',
      role: 'manager',
      password: 'AttackerChosen99',
    });

    expect(res.status).toBe(409);
    expect(res.json.code).toBe('EMAIL_BELONGS_TO_ANOTHER_ACCOUNT');
    expect(await snapshot('sipho@bookit.com')).toEqual(before);
    expect(await prisma.professional.count({ where: { providerId: clinicId } })).toBe(countBefore);
    await login('sipho@bookit.com'); // customer's own password still works
  });

  it("refuses ANOTHER business's owner and a platform operator", async () => {
    for (const email of ['thabo@bookit.com', 'master@smartpatel.co.za']) {
      const before = await snapshot(email);
      const res = await api('POST', '/api/professionals', {
        provider_id: clinicId,
        name: 'Hijack Attempt',
        email,
      });
      expect(res.status).toBe(409);
      expect(await snapshot(email)).toEqual(before);
    }
  });

  it('refuses re-pointing an existing professional at a foreign email via PATCH', async () => {
    const created = await api('POST', '/api/professionals', {
      provider_id: clinicId,
      name: 'Takeover Pivot',
    });
    expect(created.status).toBe(201);

    const before = await snapshot('lerato@bookit.com');
    const res = await api('PATCH', `/api/professionals/${created.json.id}`, {
      email: 'lerato@bookit.com',
      password: 'AttackerChosen99',
    });
    expect(res.status).toBe(409);
    expect(await snapshot('lerato@bookit.com')).toEqual(before);
    const pro = await prisma.professional.findUniqueOrThrow({ where: { id: created.json.id } });
    expect(pro.email).toBeNull(); // refused before the professional row was written
  });

  it('refuses reset-password when a professional row points at a foreign account', async () => {
    // Legacy data: a professional row already carrying a customer's email.
    const legacy = await prisma.professional.create({
      data: { providerId: clinicId, name: 'Legacy Row', email: 'lerato@bookit.com' },
    });
    createdProfessionals.push(legacy.id);
    const before = await snapshot('lerato@bookit.com');

    const res = await api('POST', `/api/professionals/${legacy.id}/reset-password`);
    expect(res.status).toBe(409);
    expect(await snapshot('lerato@bookit.com')).toEqual(before);
  });

  it("never modifies the business's own admin when they list themselves", async () => {
    const before = await snapshot('admin@bookit.com');
    const res = await api('POST', '/api/professionals', {
      provider_id: clinicId,
      name: 'Diana (owner)',
      email: 'admin@bookit.com',
      role: 'employee',
    });
    expect(res.status).toBe(201);
    expect(res.json.temporary_password).toBeUndefined();
    expect(await snapshot('admin@bookit.com')).toEqual(before);

    const reset = await api('POST', `/api/professionals/${res.json.id}/reset-password`);
    expect(reset.status).toBe(403);
    expect(await snapshot('admin@bookit.com')).toEqual(before);
  });

  it('a plain availability toggle never provisions or touches accounts', async () => {
    const legacy = await prisma.professional.create({
      data: { providerId: clinicId, name: 'Toggle Row', email: 'sipho@bookit.com' },
    });
    createdProfessionals.push(legacy.id);
    const before = await snapshot('sipho@bookit.com');
    const res = await api('PATCH', `/api/professionals/${legacy.id}`, { active: false });
    expect(res.status).toBe(200);
    expect(await snapshot('sipho@bookit.com')).toEqual(before);
  });
});

describe('WS3 — new staff logins get a unique one-time password (no Password123)', () => {
  it('issues a random temporary password; reset rotates it and revokes sessions', async () => {
    const email = `ws3-staff-${Date.now()}@example.com`;
    createdUsers.push(email);

    const res = await api('POST', '/api/professionals', {
      provider_id: clinicId,
      name: 'New Practitioner',
      email,
      role: 'employee',
    });
    expect(res.status).toBe(201);
    const temp = res.json.temporary_password as string;
    expect(temp).toMatch(/^[A-Za-z2-9]{14}$/);

    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.role).toBe('employee');
    expect(user.providerId).toBe(clinicId);
    expect(user.mustChangePassword).toBe(true);
    expect(await bcrypt.compare('Password123', user.passwordHash!)).toBe(false);
    expect(await bcrypt.compare(temp, user.passwordHash!)).toBe(true);

    const reset = await api('POST', `/api/professionals/${res.json.id}/reset-password`);
    expect(reset.status).toBe(200);
    const temp2 = reset.json.temporary_password as string;
    expect(temp2).not.toBe(temp);
    const after = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(after.pwdEpoch).toBe(user.pwdEpoch + 1);
    expect(after.mustChangePassword).toBe(true);
    expect(await bcrypt.compare(temp, after.passwordHash!)).toBe(false);
    expect(await bcrypt.compare(temp2, after.passwordHash!)).toBe(true);

    // The temporary password signs in, and the user is forced to change it.
    const cookie = await login(email, temp2);
    const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
    const meBody = (await me.json()) as any;
    expect((meBody.user ?? meBody).mustChangePassword).toBe(true);
  });

  it('rejects owner-chosen staff passwords shorter than 8 characters', async () => {
    const res = await api('POST', '/api/professionals', {
      provider_id: clinicId,
      name: 'Weak Pw',
      email: `ws3-weak-${Date.now()}@example.com`,
      password: 'short',
    });
    expect(res.status).toBe(400);
  });

  it('a user holding a known shared password cannot "keep" it', async () => {
    const cookie = await login('sipho@bookit.com');
    const res = await fetch(`${baseUrl}/api/auth/keep-password`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(400);
  });
});
