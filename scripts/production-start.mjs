#!/usr/bin/env node
/**
 * Production-Safe Startup Script for BookIt!
 * ------------------------------------------
 * 1. Verifies required environment variables via env_check.mjs
 * 2. Applies versioned Prisma migrations via server/migrate.mjs
 *    (baseline-on-legacy + `migrate deploy`; never `db push`, never accept-data-loss)
 * 3. Seeds demo data ONLY when the database is completely empty
 *    (seed.ts additionally refuses to wipe a populated production database)
 * 4. Ensures platform operator accounts exist (idempotent, create-only)
 * 5. Starts compiled Express 5 server (server/dist/index.js) with signal forwarding
 */

import { execSync, spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SERVER_DIR = path.join(ROOT, 'server');

function log(msg) {
  console.log(`[production-start] ${msg}`);
}

try {
  log('Verifying environment constraints...');
  execSync('node env_check.mjs', { cwd: SERVER_DIR, stdio: 'inherit' });
} catch (err) {
  log(`❌ Environment verification failed: ${err.message}`);
  process.exit(1);
}

try {
  log('Applying versioned database migrations (non-destructive)...');
  execSync('node migrate.mjs', {
    cwd: SERVER_DIR,
    stdio: 'inherit',
    timeout: 300_000,
    env: { ...process.env },
  });
} catch (err) {
  // Fail closed: a failed migration must NOT fall back to a lossy sync. Exiting
  // fails this release's health check, so the previous release keeps serving.
  log(`❌ Database migration failed — refusing to start: ${err.message}`);
  process.exit(1);
}

// First-boot bootstrap: seed demo data ONLY into a completely empty database.
// Checked BEFORE operator provisioning so the operators don't mask emptiness.
// The seed wipes all tables, so it is never triggered by heuristics such as
// provider counts or legacy email domains on a populated database.
try {
  const require = createRequire(path.join(SERVER_DIR, 'package.json'));
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();
  const [userCount, providerCount, bookingCount] = await Promise.all([
    prisma.user.count(),
    prisma.provider.count(),
    prisma.booking.count(),
  ]);
  await prisma.$disconnect();

  if (userCount === 0 && providerCount === 0 && bookingCount === 0) {
    log('Empty database detected — seeding initial BookIt! accounts...');
    execSync('node dist/seed.js', {
      cwd: SERVER_DIR,
      stdio: 'inherit',
      timeout: 120_000,
      env: { ...process.env },
    });
    log('Database seed completed.');
  } else {
    log(
      `Database already populated (${userCount} users, ${providerCount} providers, ${bookingCount} bookings) — seed skipped.`,
    );
  }
} catch (err) {
  log(`⚠️ Seed check warning: ${err.message}`);
}

// Idempotent operator provisioning — guarantees the platform team accounts
// exist in every environment without a full reseed (Raees / Hassen onboarding).
// Create-only: existing operator accounts are never modified.
// WS3: the initial password comes from OPERATOR_INITIAL_PASSWORD (never a
// hard-coded, publicly documented value). Without it, missing operators are
// skipped rather than created with a guessable password.
const KNOWN_SHARED_PASSWORDS = ['Password123', 'ChangeMe123!'];
try {
  log('Ensuring platform operator accounts exist...');
  const require = createRequire(path.join(SERVER_DIR, 'package.json'));
  const { PrismaClient } = require('@prisma/client');
  const bcrypt = require('bcryptjs');
  const prisma = new PrismaClient();
  const operators = [
    { email: 'ricardo@smartpatel.tech', fullName: 'Ricardo Smart', phone: '+27 82 555 0101' },
    { email: 'raees@smartpatel.tech', fullName: 'Raees Patel', phone: '+27 82 555 0102' },
    { email: 'hassen@smartpatel.tech', fullName: 'Hassen', phone: '+27 82 555 0103' },
  ];
  const existingEmails = new Set(
    (
      await prisma.user.findMany({
        where: { email: { in: operators.map((o) => o.email) } },
        select: { email: true },
      })
    ).map((u) => u.email),
  );
  const missing = operators.filter((o) => !existingEmails.has(o.email));

  const initialPassword = (process.env.OPERATOR_INITIAL_PASSWORD || '').trim();
  const passwordUsable =
    initialPassword.length >= 12 && !KNOWN_SHARED_PASSWORDS.includes(initialPassword);

  if (missing.length === 0) {
    log('All platform operator accounts present.');
  } else if (!passwordUsable) {
    log(
      `⚠️ ${missing.length} operator account(s) missing (${missing.map((o) => o.email).join(', ')}) — ` +
        'set OPERATOR_INITIAL_PASSWORD (12+ chars, not a known default) to provision them. Skipped.',
    );
  } else {
    const operatorHash = await bcrypt.hash(initialPassword, 10);
    for (const op of missing) {
      await prisma.user.create({
        data: { ...op, role: 'master', passwordHash: operatorHash, mustChangePassword: true },
      });
      log(`Provisioned platform operator ${op.email} (must change password on first login)`);
    }
  }
  await prisma.$disconnect();
} catch (err) {
  log(`⚠️ Operator ensure warning: ${err.message}`);
}

log('Starting BookIt! API & Static Server...');
const serverProcess = spawn('node', ['dist/index.js'], {
  cwd: SERVER_DIR,
  stdio: 'inherit',
  env: { ...process.env },
});

serverProcess.on('exit', (code) => {
  log(`Server exited with code ${code}`);
  process.exit(code ?? 0);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    log(`Received ${signal}, forwarding to server...`);
    serverProcess.kill(signal);
  });
}

