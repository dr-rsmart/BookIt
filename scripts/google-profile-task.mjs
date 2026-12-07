/**
 * google-profile-task.mjs — run a Playwright task in the persistent Google
 * profile (logged into Play Console). Usage: node scripts/google-profile-task.mjs scripts/tasks/<task>.mjs
 */
import { chromium } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PROFILE = 'C:/Users/Ricardo Smart/Desktop/Live Projects/TimeTrack/.playwright-google-profile';
const taskPath = path.resolve(ROOT, process.argv[2]);
const task = (await import(pathToFileURL(taskPath).href)).default;

const context = await chromium.launchPersistentContext(PROFILE, {
  headless: false,
  viewport: null,
  args: ['--start-maximized', '--disable-blink-features=AutomationControlled'],
});
const page = context.pages()[0] || (await context.newPage());
try {
  await task({ context, page });
} catch (e) {
  console.error('TASK ERROR:', e.message);
  await page.screenshot({ path: path.join(ROOT, 'task-error.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  await context.close();
}