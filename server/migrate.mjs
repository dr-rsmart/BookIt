#!/usr/bin/env node
/**
 * Safe, Non-Destructive Prisma Migration Runner
 * ---------------------------------------------
 * Used by scripts/production-start.mjs on every boot and by `npm run db:migrate`.
 *
 * 1. A legacy database created with `prisma db push` (application tables exist but
 *    there is no _prisma_migrations history) is BASELINED: the baseline migration is
 *    recorded as already applied. No SQL is executed against existing tables.
 * 2. `prisma migrate deploy` then applies any pending, reviewed migration files in order.
 * 3. A post-deploy drift check logs a warning if the live schema differs from
 *    schema.prisma (it never alters the database).
 *
 * This runner never uses db push or the accept-data-loss flag. Any failure exits
 * non-zero so the new release fails its health check and the previous release
 * keeps serving traffic.
 */

import { execSync, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA = 'prisma/schema.prisma';
const BASELINE_MIGRATION = '20261208000000_baseline';

function log(msg) {
  console.log(`[migrate] ${msg}`);
}

const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    if (!process.env[key]) process.env[key] = val;
  }
}

function run(cmd) {
  execSync(cmd, { cwd: __dirname, stdio: 'inherit', timeout: 120_000, env: process.env });
}

async function detectState() {
  const require = createRequire(path.join(__dirname, 'package.json'));
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();
  try {
    // to_regclass resolves through the connection's search_path (the ?schema= param).
    const rows = await prisma.$queryRawUnsafe(
      `SELECT to_regclass('"_prisma_migrations"') IS NOT NULL AS "hasMigrationTable",
              to_regclass('"User"') IS NOT NULL AS "hasAppTables"`,
    );
    return rows[0];
  } finally {
    await prisma.$disconnect();
  }
}

try {
  const { hasMigrationTable, hasAppTables } = await detectState();

  if (hasAppTables && !hasMigrationTable) {
    log(
      `Existing schema without migration history detected — recording ${BASELINE_MIGRATION} as applied (no SQL executed)...`,
    );
    run(`npx prisma migrate resolve --applied ${BASELINE_MIGRATION} --schema=${SCHEMA}`);
  }

  log('Applying pending migrations (prisma migrate deploy)...');
  run(`npx prisma migrate deploy --schema=${SCHEMA}`);

  // Read-only drift check: exit code 0 = in sync, 2 = differences, 1 = error.
  const drift = spawnSync(
    `npx prisma migrate diff --from-schema-datasource ${SCHEMA} --to-schema-datamodel ${SCHEMA} --exit-code`,
    { cwd: __dirname, shell: true, env: process.env, encoding: 'utf8', timeout: 120_000 },
  );
  if (drift.status === 0) {
    log('✅ Database schema matches schema.prisma.');
  } else if (drift.status === 2) {
    log('⚠️ Schema drift detected between the database and schema.prisma (no changes were made):');
    console.log(drift.stdout);
  } else {
    log(`⚠️ Drift check could not run (exit ${drift.status}); continuing.`);
  }
} catch (err) {
  log(`❌ Migration failed: ${err.message}`);
  process.exit(1);
}
