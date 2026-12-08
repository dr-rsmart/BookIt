export default async ({ page }) => {
  await page.goto('https://play.google.com/console/u/0/developers/8121995548332442173/app/4973812397820210439/tracks/internal-testing', { waitUntil: 'domcontentloaded', timeout: 45000 });
  for (let i = 0; i < 35; i++) {
    await page.waitForTimeout(1000);
    const t = await page.evaluate(() => document.body.innerText).catch(() => '');
    if (/1\.0\.0 \(6\)|version code 6|Available to internal testers|Completed|Draft release/i.test(t)) {
      const idx = t.search(/1\.0\.0 \(6\)|version code 6|Available to internal testers|Completed|Draft release/i);
      console.log('FOUND RELEASE CONTEXT:');
      console.log(t.slice(Math.max(0, idx - 300), idx + 500));
      return;
    }
  }
  console.log('no release row yet; tail:', (await page.evaluate(() => document.body.innerText)).slice(-600));
};