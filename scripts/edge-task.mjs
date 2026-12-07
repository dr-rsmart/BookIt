/**
 * edge-task.mjs — run a Playwright task against the CDP Edge instance (port 9222).
 * Usage: node scripts/edge-task.mjs scripts/tasks/<task>.mjs
 */
import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const taskPath = path.resolve(ROOT, process.argv[2]);
const task = (await import(pathToFileURL(taskPath).href)).default;

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const context = browser.contexts()[0];
const page = context.pages().find((p) => !p.url().startsWith('edge://')) || (await context.newPage());
try {
  await task({ browser, context, page });
} catch (e) {
  console.error('TASK ERROR:', e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}