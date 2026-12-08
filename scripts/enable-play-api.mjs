import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const cfg = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.config', 'configstore', 'firebase-tools.json'), 'utf8'));
const t = cfg.tokens || {};
const CLIENT_ID = '563584335869-fgrhgmd47bqnekij5i8b5pr03ho849e6.apps.googleusercontent.com';
const CLIENT_SECRET = 'j9iVZfS8kkCEFUPaAeJV0sAi';
let accessToken = t.access_token;
if (!accessToken || (t.expires_at || 0) < Date.now() + 60000) {
  const r = await fetch('https://www.googleapis.com/oauth2/v4/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: CLIENT_ID, client_secret: CLIENT_SECRET }) });
  const j = await r.json();
  if (!j.access_token) throw new Error('refresh failed: ' + JSON.stringify(j).slice(0, 200));
  accessToken = j.access_token;
}
const res = await fetch('https://serviceusage.googleapis.com/v1/projects/bookit-sa/services/androidpublisher.googleapis.com:enable', {
  method: 'POST',
  headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
  body: '{}',
});
const j = await res.json().catch(() => null);
console.log('enable HTTP', res.status, JSON.stringify(j).slice(0, 300));