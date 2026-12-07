/**
 * resubmit-watch.mjs
 * ------------------
 * Robust detached watcher: polls App Store Connect until the NEW build (version
 * greater than the currently-attached build) is VALID, then runs
 * `scripts/update-ios-review-build.mjs` to attach it and resubmit for review.
 * Retries on transient failure; survives long EAS submitter queues.
 *
 * Usage: node scripts/resubmit-watch.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const APP_ID = '6837258410';
const API = 'https://api.appstoreconnect.apple.com/v1';
const STATUS = path.join(ROOT, 'eas-resubmit-watch.status');
const key = JSON.parse(fs.readFileSync(path.join(ROOT, 'asc-api-key.json'), 'utf8'));

const b64 = (x) => Buffer.from(x).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function jwt() {
  const now = Math.floor(Date.now() / 1000);
  const h = b64(JSON.stringify({ alg: 'ES256', kid: key.key_id, typ: 'JWT' }));
  const p = b64(JSON.stringify({ iss: key.issuer_id, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' }));
  const sig = crypto.createSign('SHA256').update(h + '.' + p).sign({ key: key.key_p8, dsaEncoding: 'ieee-p1363' });
  return h + '.' + p + '.' + b64(sig);
}
async function api(p) {
  const r = await fetch(API + p, { headers: { Authorization: 'Bearer ' + jwt() } });
  return r.json();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const deadline = Date.now() + 3 * 60 * 60 * 1000;
let attempts = 0;
while (Date.now() < deadline) {
  try {
    const builds = await api(`/builds?filter[app]=${APP_ID}&sort=-uploadedDate&limit=3&fields[builds]=version,uploadedDate,processingState`);
    const latest = builds.data?.[0];
    const a = latest?.attributes;
    if (a && String(a.version) !== '3' && a.processingState === 'VALID') {
      attempts++;
      fs.writeFileSync(STATUS, `BUILD_${a.version}_VALID_ATTACHING attempt=${attempts}\n`);
      const res = spawnSync('node', ['scripts/update-ios-review-build.mjs'], { cwd: ROOT, encoding: 'utf8', timeout: 20 * 60 * 1000 });
      fs.writeFileSync(path.join(ROOT, 'eas-update2.log'), (res.stdout || '') + '\n' + (res.stderr || ''));
      const v = await api(`/apps/${APP_ID}/appStoreVersions?fields[appStoreVersions]=appStoreState&limit=3`);
      const state = v.data?.[0]?.attributes?.appStoreState;
      if (state === 'WAITING_FOR_REVIEW' || state === 'IN_REVIEW') {
        fs.writeFileSync(STATUS, `SUBMITTED state=${state} build=${a.version}\n`);
        process.exit(0);
      }
      fs.writeFileSync(STATUS, `ATTACH_RETRY state=${state} build=${a.version}\n`);
    } else if (a && (a.processingState === 'FAILED' || a.processingState === 'INVALID')) {
      fs.writeFileSync(STATUS, `BUILD_${a.version}_${a.processingState}\n`);
      process.exit(1);
    }
  } catch (e) {
    fs.writeFileSync(STATUS, 'POLL_ERROR ' + e.message + '\n');
  }
  await sleep(20000);
}
fs.writeFileSync(STATUS, 'TIMEOUT\n');
process.exit(1);
