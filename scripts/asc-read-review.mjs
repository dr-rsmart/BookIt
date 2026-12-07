/**
 * asc-read-review.mjs
 * -------------------
 * Reads the App Store Connect Resolution Center / in-flight review message and
 * downloads any attached crash log using the reviewer's already-authenticated
 * desktop Edge session via Chrome DevTools Protocol (Edge must be launched with
 * --remote-debugging-port=9222). Uses Node's built-in WebSocket + fetch.
 *
 * Usage: node scripts/asc-read-review.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CDP = 'http://127.0.0.1:9222';
const TARGET_URL =
  'https://appstoreconnect.apple.com/apps/6837258410/distribution/ios/version/inflight';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getTargets() {
  const res = await fetch(`${CDP}/json/list`);
  return res.json();
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.onopen = () => resolve(ws);
    ws.onerror = (e) => reject(new Error('WS error ' + (e.message || '')));
  });
}

let msgId = 0;
function makeSend(ws) {
  const pending = new Map();
  ws.onmessage = (ev) => {
    const data = JSON.parse(ev.data);
    if (data.id && pending.has(data.id)) {
      const { resolve, reject } = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) reject(new Error(JSON.stringify(data.error)));
      else resolve(data.result);
    }
  };
  return (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++msgId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
}

async function evaluate(send, expression, awaitPromise = false) {
  const res = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise,
  });
  if (res.exceptionDetails) {
    throw new Error('Eval exception: ' + JSON.stringify(res.exceptionDetails));
  }
  return res.result?.value;
}

async function main() {
  let targets = await getTargets();
  let page = targets.find((t) => t.type === 'page' && t.url.includes('appstoreconnect.apple.com'));
  if (!page) page = targets.find((t) => t.type === 'page');
  if (!page) {
    const res = await fetch(`${CDP}/json/new?${encodeURIComponent(TARGET_URL)}`, { method: 'PUT' });
    page = await res.json();
  }
  console.log(' Attaching to tab:', page.url);
  const ws = await connect(page.webSocketDebuggerUrl);
  const send = makeSend(ws);
  await send('Page.enable');
  await send('Runtime.enable');

  if (!page.url.includes('/version/inflight')) {
    await send('Page.navigate', { url: TARGET_URL });
  }

  // Wait for the SPA to render the review message.
  let text = '';
  for (let i = 0; i < 12; i++) {
    text = (await evaluate(send, 'document.body ? document.body.innerText : ""')) || '';
    if (/Guideline|crash|Messages/i.test(text) && text.length > 400) break;
    await sleep(1000);
  }
  fs.writeFileSync(path.join(ROOT, 'asc-review-message.txt'), text, 'utf8');
  console.log('\n===== REVIEW MESSAGE TEXT =====\n' + text.slice(0, 6000) + '\n===== END =====\n');

  const links = await evaluate(
    send,
    `JSON.stringify(Array.from(document.querySelectorAll('a')).map(a=>({href:a.href,text:(a.textContent||'').trim()})).filter(l=>l.href))`,
  );
  const parsed = JSON.parse(links || '[]');
  const crashLinks = parsed.filter((l) => /crash|\.ips|\.crash|\.zip|attachment|download/i.test(l.href + ' ' + l.text));
  console.log('Candidate attachment links:', JSON.stringify(crashLinks, null, 2));

  for (const link of crashLinks.slice(0, 3)) {
    try {
      const b64 = await evaluate(
        send,
        `(async()=>{const r=await fetch(${JSON.stringify(link.href)},{credentials:'include'});if(!r.ok)return null;const b=await r.arrayBuffer();const u=new Uint8Array(b);let s='';const CH=0x8000;for(let i=0;i<u.length;i+=CH){s+=String.fromCharCode.apply(null,u.subarray(i,i+CH));}return btoa(s);})()`,
        true,
      );
      if (!b64) { console.log('  (fetch not ok for', link.href, ')'); continue; }
      const buf = Buffer.from(b64, 'base64');
      const ext = /\.ips/i.test(link.href) ? '.ips' : /\.zip/i.test(link.href) ? '.zip' : '.crash';
      const out = path.join(ROOT, 'asc-crash-attachment' + ext);
      fs.writeFileSync(out, buf);
      console.log(`💾 Saved crash attachment (${buf.length} bytes) → ${out}`);
    } catch (e) {
      console.log('  attachment fetch failed:', e.message);
    }
  }

  ws.close();
}

main().catch((e) => {
  console.error('❌', e.message);
  process.exit(1);
});
