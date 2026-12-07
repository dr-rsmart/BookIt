export default async ({ page }) => {
  await page.goto('https://expo.dev/accounts/smart-patel-tech-solutions/projects/bookit-sa/credentials', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(7000);
  console.log('URL:', page.url());
  const text = await page.evaluate(() => document.body.innerText);
  console.log('TEXT:', text.slice(0, 2200));
};