export default async ({ page }) => {
  await page.goto('https://play.google.com/console/u/0/developers/8121995548332442173/users-and-permissions/invite', {
    waitUntil: 'domcontentloaded', timeout: 45000,
  });
  const email = page.locator('input[aria-label="Email address"]');
  await email.waitFor({ timeout: 30000 });
  await email.click();
  await email.pressSequentially('bookit-play-submit@bookit-sa.iam.gserviceaccount.com', { delay: 25 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1500);
  await page.getByText('Make this user an account admin', { exact: false }).first().click();
  await page.waitForTimeout(1000);
  const state = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button')).filter(b => /Invite user/.test(b.textContent));
    return JSON.stringify(btns.map(b => ({ text: b.textContent.trim().slice(0, 30), disabled: b.disabled })));
  });
  console.log('BUTTONS:', state);
  const bodyText = await page.evaluate(() => document.body.innerText);
  console.log('email committed as chip:', bodyText.split('bookit-play-submit').length - 1, 'occurrences');
  const btn = page.getByRole('button', { name: /Invite user/i }).last();
  await btn.click({ timeout: 15000 });
  await page.waitForTimeout(5000);
  console.log('AFTER URL:', page.url());
  const text = await page.evaluate(() => document.body.innerText);
  console.log('AFTER TEXT:', text.slice(0, 800));
  const confirmBtn = page.locator('mat-dialog-container button, [role="dialog"] button').filter({ hasText: /Invite|Confirm|Send|Yes/i }).last();
  if (await confirmBtn.count()) {
    await confirmBtn.click().catch(() => {});
    await page.waitForTimeout(4000);
    console.log('CONFIRMED:', (await page.evaluate(() => document.body.innerText)).slice(0, 400));
  }
};