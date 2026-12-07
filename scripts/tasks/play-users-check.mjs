export default async ({ page }) => {
  await page.goto('https://play.google.com/console/u/0/developers/8121995548332442173/users-and-permissions', {
    waitUntil: 'domcontentloaded', timeout: 45000,
  });
  for (let i = 0; i < 25; i++) {
    await page.waitForTimeout(1000);
    const text = await page.evaluate(() => document.body.innerText).catch(() => '');
    if (/ricardovsmart@gmail\.com/.test(text)) {
      console.log('USERS PAGE LOADED');
      console.log('play-submit present:', /bookit-play-submit/.test(text));
      const idx = text.indexOf('bookit-play-submit');
      if (idx >= 0) console.log('CONTEXT:', text.slice(Math.max(0, idx - 100), idx + 200));
      return;
    }
  }
  console.log('TIMEOUT loading users page');
};