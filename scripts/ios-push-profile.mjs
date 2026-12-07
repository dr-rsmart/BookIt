/**
 * ios-push-profile.mjs
 * Enables the Push Notifications capability on the BookIt! App ID and mints a
 * fresh IOS_APP_STORE provisioning profile (with aps-environment) via the App
 * Store Connect API key, then points eas.json at it. Fixes the EAS build error:
 * "provisioning profile doesn't include the Push Notifications capability".
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BUNDLE_ID = 'za.co.smartpatel.bookit';
const CERT_SERIAL = '5682CFEF22300711433A8DCC00D72B94';
const PROFILE_FILE = 'bookit-appstore-push.mobileprovision';
const key = JSON.parse(fs.readFileSync(path.join(ROOT, 'asc-api-key.json'), 'utf8'));

function b64url(input) {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function signJwt() {
  const header = { alg: 'ES256', kid: key.key_id, typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: key.issuer_id, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' };
  const payload = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const sig = crypto.createSign('SHA256').update(payload).sign({ key: key.key_p8, dsaEncoding: 'ieee-p1363' });
  return `${payload}.${b64url(sig)}`;
}
async function api(method, p, body) {
  const res = await fetch(`https://api.appstoreconnect.apple.com/v1${p}`, {
    method,
    headers: { Authorization: `Bearer ${signJwt()}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status}: ${JSON.stringify(json?.errors || json).slice(0, 400)}`);
  return json;
}

const bundle = await api('GET', `/bundleIds?filter[identifier]=${encodeURIComponent(BUNDLE_ID)}&limit=1`);
const bundleId = bundle.data?.[0]?.id;
if (!bundleId) throw new Error('Bundle ID not found in ASC');
console.log('bundleId resource:', bundleId);

const caps = await api('GET', `/bundleIds/${bundleId}/bundleIdCapabilities`);
const hasPush = (caps.data || []).some((c) => c.attributes?.capabilityType === 'PUSH_NOTIFICATIONS');
if (!hasPush) {
  await api('POST', '/bundleIdCapabilities', {
    data: {
      type: 'bundleIdCapabilities',
      attributes: { capabilityType: 'PUSH_NOTIFICATIONS' },
      relationships: { bundleId: { data: { type: 'bundleIds', id: bundleId } } },
    },
  });
  console.log('PUSH_NOTIFICATIONS capability enabled');
} else {
  console.log('PUSH_NOTIFICATIONS capability already enabled');
}

const certs = await api('GET', `/certificates?filter[serialNumber]=${CERT_SERIAL}&limit=1`);
const certId = certs.data?.[0]?.id;
if (!certId) throw new Error('Distribution certificate not found in ASC');
console.log('certificate resource:', certId);

const profileName = `BookIt AppStore Push ${new Date().toISOString().slice(0, 10)}`;
const profile = await api('POST', '/profiles', {
  data: {
    type: 'profiles',
    attributes: { name: profileName, profileType: 'IOS_APP_STORE' },
    relationships: {
      bundleId: { data: { type: 'bundleIds', id: bundleId } },
      certificates: { data: [{ type: 'certificates', id: certId }] },
    },
  },
});
const content = profile.data?.attributes?.profileContent;
if (!content) throw new Error('Profile content missing in ASC response');
fs.writeFileSync(path.join(ROOT, PROFILE_FILE), Buffer.from(content, 'base64'));
console.log('profile written:', PROFILE_FILE);

const easPath = path.join(ROOT, 'eas.json');
const eas = JSON.parse(fs.readFileSync(easPath, 'utf8'));
eas.build.production.ios = { ...eas.build.production.ios, provisioningProfilePath: `./${PROFILE_FILE}` };
fs.writeFileSync(easPath, JSON.stringify(eas, null, 2) + '\n');
console.log('eas.json production.ios.provisioningProfilePath set');

const giPath = path.join(ROOT, '.gitignore');
let gi = fs.readFileSync(giPath, 'utf8');
if (!gi.includes('*.mobileprovision')) {
  fs.writeFileSync(giPath, gi.trimEnd() + '\n*.mobileprovision\n');
  console.log('.gitignore: *.mobileprovision added');
}
console.log('DONE - ready to rebuild');