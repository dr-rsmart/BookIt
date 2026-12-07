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
  // Expand the account-wide permissions accordion
  await page.getByText('Give account-wide permissions', { exact: false }).first().click();
  await page.waitForTimeout(1500);
  // Check the Admin (all permissions) checkbox — first checkbox in the expanded section
  const adminRow = page.getByText('Admin (all permissions)', { exact: false }).first();
  await adminRow.click();
  await page.waitForTimeout(1000);
  let st = await page.evaluate(() => {
    const cbs = Array.from(document.querySelectorAll('input[type="checkbox"]'));
    const admin = cbs.find(c => { let p = c; for (let i=0;i<6&&p;i++){ if (/Admin \(all permissions\)/.test(p.textContent||'')) return true; p = p.parentElement; } return false; });
    const b = Array.from(document.querySelectorAll('button')).find(x => /Invite user/.test(x.textContent));
    return { adminChecked: admin ? admin.checked : 'not-found', btnDisabled: b ? b.disabled : 'no-btn' };
  });
  console.log('STATE after label click:', JSON.stringify(st));
  if (st.adminChecked !== true) {
    await page.evaluate(() => {
      const cbs = Array.from(document.querySelectorAll('input[type="checkbox"]'));
      const admin = cbs.find(c => { let p = c; for (let i=0;i<6&&p;i++){ if (/Admin \(all permissions\)/.test(p.textContent||'')) return true; p = p.parentElement; } return false; });
      if (admin) admin.click();
    });
    await page.waitForTimeout(800);
    st = await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('button')).find(x => /Invite user/.test(x.textContent));
      return { btnDisabled: b ? b.disabled : 'no-btn' };
    });
    console.log('STATE after native click:', JSON.stringify(st));
  }
  if (st.btnDisabled) { await page.screenshot({ path: 'invite-stuck.png' }); console.log('STILL DISABLED - screenshot saved'); return; }
  await page.getByRole('button', { name: /Invite user/i }).last().click();
  await page.waitForTimeout(5000);
  console.log('AFTER URL:', page.url());
  console.log('AFTER TEXT:', (await page.evaluate(() => document.body.innerText)).slice(0, 600));
  const confirmBtn = page.locator('mat-dialog-container button, [role="dialog"] button').filter({ hasText: /Invite|Confirm|Send|Yes/i }).last();
  if (await confirmBtn.count()) { await confirmBtn.click().catch(() => {}); await page.waitForTimeout(4000); }
  await page.goto('https://play.google.com/console/u/0/developers/8121995548332442173/users-and-permissions', { waitUntil: 'domcontentloaded', timeout: 45000 });
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(1000);
    const t = await page.evaluate(() => document.body.innerText).catch(() => '');
    if (/ricardovsmart@gmail\.com/.test(t)) { console.log('VERIFY play-submit present:', /bookit-play-submit/.test(t)); return; }
  }
};