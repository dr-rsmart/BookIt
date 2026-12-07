import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const s = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.expo', 'state.json'), 'utf8'));
const raw = s.auth.sessionSecret;
const id = JSON.parse(raw).id;
const variants = [
  ['cookie expo_session=raw', { Cookie: 'expo_session=' + raw }],
  ['cookie __Secure-expo_session=raw', { Cookie: '__Secure-expo_session=' + raw }],
  ['cookie expo_session=id', { Cookie: 'expo_session=' + id }],
  ['bearer raw', { Authorization: 'Bearer ' + raw }],
];
for (const [name, hdr] of variants) {
  const r = await fetch('https://api.expo.dev/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...hdr },
    body: JSON.stringify({ query: '{ viewer { id username } }' }),
  });
  const t = await r.text();
  console.log(name + ' -> HTTP ' + r.status + ' ' + t.slice(0, 140));
}
