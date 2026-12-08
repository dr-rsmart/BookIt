import fs from 'node:fs';
import crypto from 'node:crypto';
const sa = JSON.parse(fs.readFileSync('google-service-account.json', 'utf8'));
const PKG = 'za.co.smartpatel.bookit';
const b64url = (x) => Buffer.from(x).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function jwt() {
  const now = Math.floor(Date.now() / 1000);
  const payload = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64url(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const sig = crypto.createSign('RSA-SHA256').update(payload).sign(sa.private_key);
  return payload + '.' + b64url(sig);
}
const tokRes = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt() }) });
const tok = await tokRes.json();
if (!tok.access_token) throw new Error('token: ' + JSON.stringify(tok).slice(0, 200));
const H = { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' };
const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PKG}`;
async function api(method, p, body) {
  const r = await fetch(base + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status}: ${JSON.stringify(j).slice(0, 300)}`);
  return j;
}
const edit = await api('POST', '/edits', {});
const editId = edit.id;
console.log('edit:', editId);
const bundles = await api('GET', `/edits/${editId}/bundles`);
const codes = (bundles.bundles || []).map(b => b.versionCode);
console.log('uploaded bundles:', codes.join(','));
if (!codes.includes(6)) throw new Error('vc6 not present among uploaded bundles');
const track = await api('PUT', `/edits/${editId}/tracks/internal`, { track: 'internal', releases: [{ name: '1.0.0 (6)', versionCodes: ['6'], status: 'completed' }] });
console.log('track release set:', JSON.stringify(track.releases || track).slice(0, 200));
const committed = await api('POST', `/edits/${editId}:commit`, {});
console.log('COMMITTED edit:', committed.id);
console.log('DONE - vc6 released to internal track');