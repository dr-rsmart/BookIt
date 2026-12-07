/**
 * cdp-dump.mjs — attach to CDP Edge (port 9222), navigate to argv[2], dump page
 * text + clickable elements (buttons/links) so we can drive the Expo dashboard.
 * Usage: node scripts/cdp-dump.mjs <url>
 */
const CDP = 'http://127.0.0.1:9222';
const url = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const targets = await (await fetch(`${CDP}/json/list`)).json();
  let page = targets.find((t) => t.type === 'page');
  if (!page) {
    page = await (await fetch(`${CDP}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const d = JSON.parse(ev.data);
    if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(JSON.stringify(d.error))) : p.res(d.result); }
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.value;

  await send('Page.enable');
  await send('Page.navigate', { url });
  let text = '';
  for (let i = 0; i < 15; i++) {
    text = (await evalJs('document.body ? document.body.innerText : ""')) || '';
    if (text.length > 200) break;
    await sleep(1000);
  }
  console.log('URL: ' + (await evalJs('location.href')));
  console.log('TEXT:\n' + text.slice(0, 3000));
  const clickables = await evalJs(`JSON.stringify(Array.from(document.querySelectorAll('button,a,[role=button]')).map(e=>({tag:e.tagName,text:(e.textContent||'').trim().slice(0,60)})).filter(x=>x.text))`);
  console.log('CLICKABLES: ' + clickables);
  ws.close();
}
main().catch((e) => { console.error('ERR ' + e.message); process.exit(1); });
