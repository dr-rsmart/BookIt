/**
 * google-keys.mjs — mint the FCM (firebase-adminsdk) key and a Play-submission
 * service account key for bookit-sa using the Firebase CLI's OAuth session.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROJECT = 'bookit-sa';
const cfgPath = path.join(os.homedir(), '.config', 'configstore', 'firebase-tools.json');
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const tokens = cfg.tokens || {};
const CLIENT_ID = '563584335869-fgrhgmd47bqnekij5i8b5pr03ho849e6.apps.googleusercontent.com';
const CLIENT_SECRET = 'j9iVZfS8kkCEFUPaAeJV0sAi';

let accessToken = tokens.access_token;
if (!accessToken || (tokens.expires_at || 0) < Date.now() + 60000) {
  const res = await fetch('https://www.googleapis.com/oauth2/v4/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    }),
  });
  const j = await res.json();
  if (!j.access_token) throw new Error('token refresh failed: ' + JSON.stringify(j).slice(0, 200));
  accessToken = j.access_token;
  console.log('access token refreshed, scope:', (j.scope || '').slice(0, 120));
}

async function iam(method, p, body) {
  const res = await fetch(`https://iam.googleapis.com/v1${p}`, {
    method,
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status}: ${JSON.stringify(j).slice(0, 300)}`);
  return j;
}

// 1. FCM key: firebase-adminsdk service account (auto-created by Firebase)
const sas = await iam('GET', `/projects/${PROJECT}/serviceAccounts?pageSize=50`);
const admin = (sas.accounts || []).find((a) => a.email.startsWith('firebase-adminsdk'));
if (!admin) throw new Error('firebase-adminsdk service account not found');
console.log('FCM service account:', admin.email);
const fcmKey = await iam('POST', `/projects/${PROJECT}/serviceAccounts/${admin.email}/keys`, {
  privateKeyType: 'TYPE_GOOGLE_CREDENTIALS_FILE',
});
fs.writeFileSync('fcm-service-account.json', Buffer.from(fcmKey.privateKeyData, 'base64'));
console.log('fcm-service-account.json written');

// 2. Play-submission service account + key
const playEmail = `bookit-play-submit@${PROJECT}.iam.gserviceaccount.com`;
try {
  await iam('POST', `/projects/${PROJECT}/serviceAccounts`, {
    accountId: 'bookit-play-submit',
    serviceAccount: { displayName: 'BookIt Play Submit' },
  });
  console.log('created service account:', playEmail);
} catch (e) {
  if (String(e.message).includes('409') || String(e.message).includes('ALREADY_EXISTS')) {
    console.log('service account already exists:', playEmail);
  } else throw e;
}
const playKey = await iam('POST', `/projects/${PROJECT}/serviceAccounts/${playEmail}/keys`, {
  privateKeyType: 'TYPE_GOOGLE_CREDENTIALS_FILE',
});
fs.writeFileSync('google-service-account.json', Buffer.from(playKey.privateKeyData, 'base64'));
console.log('google-service-account.json written');
console.log('DONE');