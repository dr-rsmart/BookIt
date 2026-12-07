import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const LOG = path.join(ROOT, 'eas-android-build.log');
const STATUS = path.join(ROOT, 'eas-android-submit.status');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const deadline = Date.now() + 45 * 60 * 1000;
while (Date.now() < deadline) {
  let log = '';
  try { log = fs.readFileSync(LOG, 'utf8'); } catch {}
  if (/Build failed|Build canceled/i.test(log)) { fs.writeFileSync(STATUS, 'BUILD_FAILED\n'); process.exit(1); }
  if (/Build finished/i.test(log)) {
    fs.writeFileSync(STATUS, 'BUILD_FINISHED_SUBMITTING\n');
    const res = spawnSync('npx', ['eas', 'submit', '--platform', 'android', '--latest', '--non-interactive'], { cwd: ROOT, shell: true, encoding: 'utf8', timeout: 20 * 60 * 1000 });
    fs.writeFileSync(path.join(ROOT, 'eas-android-submit.log'), (res.stdout || '') + '\n' + (res.stderr || ''));
    fs.writeFileSync(STATUS, res.status === 0 ? 'SUBMITTED\n' : 'SUBMIT_FAILED\n');
    process.exit(res.status === 0 ? 0 : 1);
  }
  await sleep(20000);
}
fs.writeFileSync(STATUS, 'TIMEOUT\n');