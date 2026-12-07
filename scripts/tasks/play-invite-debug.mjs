export default async ({ page }) => {
  await page.goto('https://play.google.com/console/u/0/developers/8121995548332442173/users-and-permissions/invite', {
    waitUntil: 'domcontentloaded', timeout: 45000,
  });
  const email = page.locator('input[aria-label="Email address"]');
  await email.waitFor({ timeout: 30000 });
  await email.click();
  await email.pressSequentially('bookit-play-submit@bookit-sa.iam.gserviceaccount.com', { delay: 20 });
  await page.keyboard.press('Tab');
  await page.waitForTimeout(1500);
  const info = await page.evaluate(() => {
    const inp = document.querySelector('input[aria-label="Email address"]');
    const cbs = Array.from(document.querySelectorAll('input[type="checkbox"]')).slice(0, 6).map(cb => {
      let label = '';
      let p = cb.closest('label') || cb.parentElement;
      for (let i = 0; i < 4 && p; i++) { label = (p.textContent || '').trim().slice(0, 60); if (label) break; p = p.parentElement; }
      return { checked: cb.checked, label };
    });
    return { emailValue: inp ? inp.value : null, checkboxes: cbs };
  });
  console.log(JSON.stringify(info, null, 1));
  await page.screenshot({ path: 'invite-form.png', fullPage: false });
  console.log('screenshot saved');
};