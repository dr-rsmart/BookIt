export default async ({ page }) => {
  await page.goto('https://play.google.com/console/u/0/developers/8121995548332442173/users-and-permissions', {
    waitUntil: 'domcontentloaded', timeout: 45000,
  });
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(1000);
    const text = await page.evaluate(() => document.body.innerText).catch(() => '');
    if (/Invite|Users and permissions|Sign in|accounts\.google/.test(text + page.url())) {
      console.log('URL:', page.url());
      console.log('TEXT:', text.slice(0, 2000));
      return;
    }
  }
  console.log('TIMEOUT. URL:', page.url());
  const text = await page.evaluate(() => document.body.innerText);
  console.log('TEXT:', text.slice(0, 1200));
  await page.screenshot({ path: 'play-users-state.png' });
};