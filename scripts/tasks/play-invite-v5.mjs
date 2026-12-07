export default async ({ page }) => {
  await page.goto('https://play.google.com/console/u/0/developers/8121995548332442173/users-and-permissions/invite', {
    waitUntil: 'domcontentloaded', timeout: 45000,
  });
  const email = page.locator('input[aria-label="Email address"]');
  await email.waitFor({ timeout: 30000 });
  await email.click();
  await email.pressSequentially('bookit-play-submit@bookit-sa.iam.gserviceaccount.com', { delay: 20 });
  await page.keyboard.press('Tab');
  await page.waitForTimeout(1000);
  const clicked = await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll('*'));
    const label = all.find(e => e.children.length === 0 && (e.textContent || '').trim() === 'Make this user an account admin');
    let row = label;
    for (let i = 0; i < 6 && row; i++) {
      const sw = row.querySelector('button[role="switch"], .mdc-switch, mat-slide-toggle button');
      if (sw) { sw.click(); return 'clicked:' + (sw.getAttribute('aria-checked') || sw.className.slice(0, 30)); }
      row = row.parentElement;
    }
    return 'not-found';
  });
  console.log('admin toggle:', clicked);
  await page.waitForTimeout(1200);
  const st = await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find(x => /Invite user/.test(x.textContent));
    const sw = Array.from(document.querySelectorAll('button[role="switch"]')).map(s => s.getAttribute('aria-checked'));
    return { btnDisabled: b ? b.disabled : 'no-btn', switches: sw };
  });
  console.log('STATE:', JSON.stringify(st));
  if (st.btnDisabled) { await page.screenshot({ path: 'invite-stuck.png' }); console.log('STILL DISABLED'); return; }
  await page.getByRole('button', { name: /Invite user/i }).last().click();
  await page.waitForTimeout(5000);
  console.log('AFTER URL:', page.url());
  console.log('AFTER TEXT:', (await page.evaluate(() => document.body.innerText)).slice(0, 600));
  const confirmBtn = page.locator('mat-dialog-container button, [role="dialog"] button').filter({ hasText: /Invite|Confirm|Send|Yes/i }).last();
  if (await confirmBtn.count()) { await confirmBtn.click().catch(() => {}); await page.waitForTimeout(4000); console.log('confirm clicked'); }
  await page.goto('https://play.google.com/console/u/0/developers/8121995548332442173/users-and-permissions', { waitUntil: 'domcontentloaded', timeout: 45000 });
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(1000);
    const t = await page.evaluate(() => document.body.innerText).catch(() => '');
    if (/ricardovsmart@gmail\.com/.test(t)) { console.log('VERIFY play-submit present:', /bookit-play-submit/.test(t)); return; }
  }
};