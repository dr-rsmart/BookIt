export default async ({ page }) => {
  await page.goto('https://play.google.com/console/u/0/developers/8121995548332442173/users-and-permissions/invite', {
    waitUntil: 'domcontentloaded', timeout: 45000,
  });
  const email = page.locator('input[aria-label="Email address"]');
  await email.waitFor({ timeout: 30000 });
  await email.fill('bookit-play-submit@bookit-sa.iam.gserviceaccount.com');
  await page.waitForTimeout(1000);
  const adminChecked = await page.evaluate(() => {
    const leaves = Array.from(document.querySelectorAll('label,span,div')).filter(e => /Make this user an account admin/.test(e.textContent || '') && e.textContent.length < 80);
    let node = leaves[leaves.length - 1];
    while (node && !node.querySelector('input[type="checkbox"]')) node = node.parentElement;
    const cb = node && node.querySelector('input[type="checkbox"]');
    if (!cb) return 'checkbox-not-found';
    if (!cb.checked) cb.click();
    return 'checked=' + cb.checked;
  });
  console.log('admin checkbox:', adminChecked);
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: /Invite user/i }).last().click();
  await page.waitForTimeout(4000);
  let text = await page.evaluate(() => document.body.innerText);
  console.log('AFTER SUBMIT URL:', page.url());
  console.log('AFTER SUBMIT TEXT:', text.slice(0, 900));
  // Handle a confirmation dialog if present
  const confirmBtn = page.locator('mat-dialog-container button, [role="dialog"] button').filter({ hasText: /Invite|Confirm|Send|Yes/i }).last();
  if (await confirmBtn.count()) {
    await confirmBtn.click().catch(() => {});
    await page.waitForTimeout(4000);
    text = await page.evaluate(() => document.body.innerText);
    console.log('AFTER CONFIRM TEXT:', text.slice(0, 600));
  }
  // Verify in users list
  await page.goto('https://play.google.com/console/u/0/developers/8121995548332442173/users-and-permissions', { waitUntil: 'domcontentloaded', timeout: 45000 });
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(1000);
    const t = await page.evaluate(() => document.body.innerText).catch(() => '');
    if (/ricardovsmart@gmail\.com/.test(t)) {
      console.log('VERIFY play-submit present:', /bookit-play-submit/.test(t));
      const idx = t.indexOf('bookit-play-submit');
      if (idx >= 0) console.log('CONTEXT:', t.slice(Math.max(0, idx - 80), idx + 160));
      return;
    }
  }
  console.log('VERIFY timeout');
};