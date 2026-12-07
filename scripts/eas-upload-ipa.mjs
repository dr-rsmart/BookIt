/**
 * eas-upload-ipa.mjs
 * ------------------
 * EAS Build `eas-build-on-success` hook (runs on the macOS builder). Bypasses a
 * stalled EAS Submit queue by uploading the freshly-built .ipa straight to App
 * Store Connect with `xcrun altool` using the ASC API key (JWT). Gated by
 * BOOKIT_UPLOAD_IPA=1 so normal builds are unaffected.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

if (process.env.BOOKIT_UPLOAD_IPA !== '1') {
  console.log('[upload-ipa] BOOKIT_UPLOAD_IPA not set — skipping.');
  process.exit(0);
}

const KEY_ID = process.env.ASC_API_KEY_ID || 'T7F5PP484B';
const ISSUER = process.env.ASC_API_ISSUER_ID || '910ea587-6238-4237-892d-8b8adf531d71';
const p8b64 = process.env.ASC_API_KEY_P8;
if (!p8b64) {
  console.error('[upload-ipa] ASC_API_KEY_P8 env missing.');
  process.exit(1);
}

// Locate the built .ipa anywhere under the working directory.
function findIpa(dir, depth = 0) {
  if (depth > 6) return null;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) {
    if (e.isFile() && e.name.endsWith('.ipa')) return path.join(dir, e.name);
  }
  for (const e of entries) {
    if (e.isDirectory() && !['node_modules', '.git', 'Pods'].includes(e.name)) {
      const found = findIpa(path.join(dir, e.name), depth + 1);
      if (found) return found;
    }
  }
  return null;
}

const ipa = findIpa(process.cwd());
if (!ipa) {
  console.error('[upload-ipa] No .ipa found under ' + process.cwd());
  process.exit(1);
}
console.log('[upload-ipa] Found IPA: ' + ipa);

const keysDir = path.join(process.cwd(), 'private_keys');
fs.mkdirSync(keysDir, { recursive: true });
fs.writeFileSync(path.join(keysDir, `AuthKey_${KEY_ID}.p8`), Buffer.from(p8b64, 'base64').toString('utf8'));

const cmd = `xcrun altool --upload-app -f "${ipa}" --platform ios --api-key ${KEY_ID} --api-issuer ${ISSUER}`;
console.log('[upload-ipa] ' + cmd);
execSync(cmd, { stdio: 'inherit', env: { ...process.env, API_PRIVATE_KEYS_DIR: keysDir } });
console.log('[upload-ipa] ✅ IPA uploaded to App Store Connect.');
