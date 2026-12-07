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
  const res = await page.evaluate(() => {
    const leaves = Array.from(document.querySelectorAll('label,span,div')).filter(e => /Make this user an account admin/.test(e.textContent || '') && e.textContent.length < 80);
    let node = leaves[leaves.length - 1];
    while (node && !node.querySelector('input[type="checkbox"]')) node = node.parentElement;
    const cb = node && node.querySelector('input[type="checkbox"]');
    if (!cb) return 'checkbox-not-found';
    if (!cb.checked) cb.click();
    return 'checked=' + cb.checked;
  });
  console.log('admin toggle:', res);
  await page.waitForTimeout(1200);
  const st = await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find(x => /Invite user/.test(x.textContent));
    return { btnDisabled: b ? b.disabled : 'no-btn' };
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