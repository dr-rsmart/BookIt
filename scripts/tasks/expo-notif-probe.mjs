export default async ({ page }) => {
  await page.goto('https://expo.dev/accounts/smart-patel-tech-solutions/projects/bookit-sa/settings/notifications', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(7000);
  console.log('URL:', page.url());
  const text = await page.evaluate(() => document.body.innerText);
  console.log('TEXT:', text.slice(0, 2500));
  const inputs = await page.evaluate(() => JSON.stringify(Array.from(document.querySelectorAll('input')).map(e => ({ type: e.type, accept: e.accept, aria: e.getAttribute('aria-label') }))));
  console.log('INPUTS:', inputs);
};