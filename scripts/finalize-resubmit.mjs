/**
 * finalize-resubmit.mjs
 * ---------------------
 * Clears the stale REJECTED review submission that still holds version 1.0,
 * then adds the version to the READY_FOR_REVIEW submission and submits it,
 * moving BookIt! to "Waiting for Review". Uses asc-api-key.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const APP_ID = '6837258410';
const VERSION_ID = 'a51a2164-e23a-4e1f-befa-0201fb4b56e5';
const OLD_SUB = 'b7b28739-4f54-41c1-b9a1-7a542156ac47';
const API = 'https://api.appstoreconnect.apple.com/v1';
const key = JSON.parse(fs.readFileSync(path.join(ROOT, 'asc-api-key.json'), 'utf8'));

const b64 = (x) => Buffer.from(x).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function jwt() {
  const now = Math.floor(Date.now() / 1000);
  const h = b64(JSON.stringify({ alg: 'ES256', kid: key.key_id, typ: 'JWT' }));
  const p = b64(JSON.stringify({ iss: key.issuer_id, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' }));
  const sig = crypto.createSign('SHA256').update(h + '.' + p).sign({ key: key.key_p8, dsaEncoding: 'ieee-p1363' });
  return h + '.' + p + '.' + b64(sig);
}
async function api(p, method = 'GET', body) {
  const r = await fetch(API + p, {
    method,
    headers: { Authorization: 'Bearer ' + jwt(), Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  if (!r.ok && !(method === 'DELETE' && r.status === 204)) {
    const detail = json?.errors?.map((e) => `${e.code}: ${e.detail}`).join(' | ') || JSON.stringify(json);
    throw new Error(`${method} ${p} (${r.status}): ${detail}`);
  }
  return json;
}

// 1. Free the version from the stale rejected submission.
try {
  await api(`/reviewSubmissions/${OLD_SUB}`, 'PATCH', { data: { type: 'reviewSubmissions', id: OLD_SUB, attributes: { canceled: true } } });
  console.log('✅ Canceled old rejected submission.');
} catch (e) {
  console.log('cancel note:', e.message);
  try {
    await api(`/reviewSubmissions/${OLD_SUB}`, 'DELETE');
    console.log('✅ Deleted old rejected submission.');
  } catch (e2) {
    console.log('delete note:', e2.message);
    const items = await api(`/reviewSubmissions/${OLD_SUB}/items`);
    for (const it of items.data || []) {
      try { await api(`/reviewSubmissionItems/${it.id}`, 'DELETE'); console.log('✅ Removed rejected item ' + it.id); } catch (e3) { console.log('item note:', e3.message); }
    }
  }
}

// 2. Locate (or create) a READY_FOR_REVIEW submission and add the version.
let subs = await api(`/apps/${APP_ID}/reviewSubmissions?filter[platform]=IOS&filter[state]=READY_FOR_REVIEW`);
let subId = subs.data?.[0]?.id;
if (!subId) {
  const created = await api('/reviewSubmissions', 'POST', { data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: { data: { type: 'apps', id: APP_ID } } } } });
  subId = created.data.id;
}
console.log('Using reviewSubmission ' + subId);
try {
  await api('/reviewSubmissionItems', 'POST', { data: { type: 'reviewSubmissionItems', relationships: { reviewSubmission: { data: { type: 'reviewSubmissions', id: subId } }, appStoreVersion: { data: { type: 'appStoreVersions', id: VERSION_ID } } } } });
  console.log('✅ Version added to submission.');
} catch (e) {
  console.log('add-item note:', e.message);
}

// 3. Submit.
await api(`/reviewSubmissions/${subId}`, 'PATCH', { data: { type: 'reviewSubmissions', id: subId, attributes: { submitted: true } } });
console.log('✅ Submitted for review.');

const v = await api(`/apps/${APP_ID}/appStoreVersions?fields[appStoreVersions]=versionString,appStoreState&limit=3`);
console.log('VERSION STATE: ' + JSON.stringify((v.data || []).map((x) => ({ v: x.attributes.versionString, s: x.attributes.appStoreState }))));
