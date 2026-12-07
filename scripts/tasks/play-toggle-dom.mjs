export default async ({ page }) => {
  await page.goto('https://play.google.com/console/u/0/developers/8121995548332442173/users-and-permissions/invite', {
    waitUntil: 'domcontentloaded', timeout: 45000,
  });
  await page.locator('input[aria-label="Email address"]').waitFor({ timeout: 30000 });
  await page.waitForTimeout(2000);
  const html = await page.evaluate(() => {
    const leaves = Array.from(document.querySelectorAll('*')).filter(e => e.children.length === 0 && (e.textContent || '').trim() === 'Make this user an account admin');
    const leaf = leaves[0];
    if (!leaf) return 'label not found';
    let row = leaf.parentElement;
    for (let i = 0; i < 3 && row; i++) row = row.parentElement;
    return row ? row.outerHTML.slice(0, 2500) : 'no row';
  });
  console.log(html);
};