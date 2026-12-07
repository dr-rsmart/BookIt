export default async ({ page }) => {
  await page.goto('https://expo.dev/accounts/smart-patel-tech-solutions/projects/bookit-sa/credentials', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(6000);
  // Click the Android application identifier row to expand/manage it
  const androidSection = page.locator('text=Android').first();
  await androidSection.waitFor({ timeout: 20000 });
  const row = page.getByText('za.co.smartpatel.bookit').first();
  await row.click();
  await page.waitForTimeout(4000);
  console.log('URL:', page.url());
  const text = await page.evaluate(() => document.body.innerText);
  console.log('TEXT:', text.slice(0, 2800));
};