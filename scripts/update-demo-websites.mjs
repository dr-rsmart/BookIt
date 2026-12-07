/**
 * update-demo-websites.mjs
 * ------------------------
 * One-off data migration: sets the public `website` field of every seeded demo
 * business to the canonical BookIt! domain (https://book-it.tech) so demo
 * accounts reflect the live production website.
 *
 * Usage: node scripts/update-demo-websites.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.resolve(__dirname, '..', 'server');
const envPath = path.join(SERVER_DIR, '.env');

if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    if (!process.env[key]) process.env[key] = val;
  }
}

const require = createRequire(path.join(SERVER_DIR, 'package.json'));
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const WEBSITE = 'https://book-it.tech';

try {
  const result = await prisma.provider.updateMany({
    where: { OR: [{ website: '' }, { website: null }] },
    data: { website: WEBSITE },
  });
  const total = await prisma.provider.count();
  console.log(`✅ Updated ${result.count} demo business website(s) to ${WEBSITE} (${total} providers total).`);
} catch (err) {
  console.error('❌ Failed to update demo websites:', err.message);
  process.exit(1);
} finally {
  await prisma.$disconnect();
}
