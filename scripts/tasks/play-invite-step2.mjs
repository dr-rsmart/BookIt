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
  await page.waitForTimeout(5000);
  console.log('URL:', page.url());
  const text = await page.evaluate(() => document.body.innerText);
  console.log('TEXT:', text.slice(0, 1800));
};