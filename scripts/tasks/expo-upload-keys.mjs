export default async ({ page }) => {
  await page.goto('https://expo.dev/accounts/smart-patel-tech-solutions/projects/bookit-sa/credentials/android/za.co.smartpatel.bookit', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(6000);

  async function upload(buttonText, filePath) {
    await page.getByText(buttonText, { exact: false }).first().click();
    await page.waitForTimeout(2500);
    const fileInput = page.locator('input[type="file"]');
    if (await fileInput.count()) {
      await fileInput.first().setInputFiles(filePath);
      console.log('file set for:', buttonText);
    } else {
      console.log('no file input found for:', buttonText);
      console.log('DIALOG TEXT:', (await page.evaluate(() => document.body.innerText)).slice(0, 800));
      return;
    }
    await page.waitForTimeout(4000);
    // confirm button in dialog if present
    const confirm = page.locator('button').filter({ hasText: /^(Upload|Save|Add|Confirm|Done)$/i }).last();
    if (await confirm.count()) { await confirm.click().catch(() => {}); await page.waitForTimeout(3000); }
    console.log('AFTER:', (await page.evaluate(() => document.body.innerText)).slice(0, 300));
  }

  await upload('Add a service account key', 'C:/Users/Ricardo Smart/Desktop/BookIT/fcm-service-account.json');
  await page.waitForTimeout(2000);
  await upload('Add a Google service account key', 'C:/Users/Ricardo Smart/Desktop/BookIT/google-service-account.json');
  await page.waitForTimeout(2000);
  const final = await page.evaluate(() => document.body.innerText);
  console.log('FCM configured:', /firebase-adminsdk|bookit-sa\.iam/.test(final));
  console.log('FINAL TEXT:', final.slice(0, 1500));
};