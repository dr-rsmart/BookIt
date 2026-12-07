export default async ({ page }) => {
  await page.goto('https://play.google.com/console/u/0/developers/8121995548332442173/users-and-permissions', {
    waitUntil: 'domcontentloaded', timeout: 45000,
  });
  await page.getByRole('button', { name: /Invite new users/i }).first().waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: /Invite new users/i }).first().click();
  await page.waitForTimeout(4000);
  console.log('URL:', page.url());
  const text = await page.evaluate(() => document.body.innerText);
  console.log('TEXT:', text.slice(0, 2500));
  const inputs = await page.evaluate(() => JSON.stringify(Array.from(document.querySelectorAll('input,textarea')).map(e => ({ type: e.type, placeholder: e.placeholder, name: e.name, aria: e.getAttribute('aria-label') }))));
  console.log('INPUTS:', inputs);
};