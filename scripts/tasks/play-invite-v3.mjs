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
  const cb = page.locator('input[type="checkbox"]').first();
  try { await cb.check({ timeout: 5000 }); } catch {
    await page.locator('.mdc-checkbox').first().click();
  }
  await page.waitForTimeout(1000);
  const st = await page.evaluate(() => {
    const c = document.querySelector('input[type="checkbox"]');
    const b = Array.from(document.querySelectorAll('button')).find(x => /Invite user/.test(x.textContent));
    return { adminChecked: c && c.checked, btnDisabled: b && b.disabled };
  });
  console.log('STATE:', JSON.stringify(st));
  if (st.btnDisabled) { console.log('still disabled - aborting'); return; }
  await page.getByRole('button', { name: /Invite user/i }).last().click();
  await page.waitForTimeout(5000);
  console.log('AFTER URL:', page.url());
  let text = await page.evaluate(() => document.body.innerText);
  console.log('AFTER TEXT:', text.slice(0, 700));
  const confirmBtn = page.locator('mat-dialog-container button, [role="dialog"] button').filter({ hasText: /Invite|Confirm|Send|Yes/i }).last();
  if (await confirmBtn.count()) {
    await confirmBtn.click().catch(() => {});
    await page.waitForTimeout(4000);
    console.log('CONFIRMED:', (await page.evaluate(() => document.body.innerText)).slice(0, 400));
  }
  await page.goto('https://play.google.com/console/u/0/developers/8121995548332442173/users-and-permissions', { waitUntil: 'domcontentloaded', timeout: 45000 });
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(1000);
    const t = await page.evaluate(() => document.body.innerText).catch(() => '');
    if (/ricardovsmart@gmail\.com/.test(t)) {
      console.log('VERIFY play-submit present:', /bookit-play-submit/.test(t));
      return;
    }
  }
};