import { expect, Page, test } from '@playwright/test';
import { login } from './auth-helpers';

// A real bill-sized image drawn in the browser, so the photo goes through resize, upload and re-encode.
async function billPhoto(page: Page) {
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 1200;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#fffdf5';
    context.fillRect(0, 0, 900, 1200);
    context.fillStyle = '#123c31';
    context.font = 'bold 54px sans-serif';
    context.fillText('SURAT TEXTILES', 60, 120);
    context.font = '36px sans-serif';
    ['Bill ST/889', 'LR VRL-55 102', '4 bundles', 'Total 48,250.00'].forEach((line, index) =>
      context.fillText(line, 60, 240 + index * 80),
    );
    return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
  });
  return { name: 'bill.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(data, 'base64') };
}

test('owner enables goods received, records a delivery with a bill photo, edits and deletes it', async ({
  page,
}) => {
  await login(page, 'Owner', '+919855555201');
  await page.getByLabel('Shop name', { exact: true }).fill('Goods fixture shop');
  await page.getByRole('button', { name: 'Create shop', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open Hishob', exact: true })).toBeVisible();

  // Off by default: nothing on the home screen until the owner turns it on.
  await expect(page.getByRole('button', { name: 'Goods received', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Record delivery', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Shop settings', exact: true }).click();
  await expect(page.getByLabel('Managers can record deliveries', { exact: true })).toHaveCount(0);
  await page.getByLabel('Enable goods received', { exact: true }).click();
  await expect(page.getByLabel('Managers can record deliveries', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Save shop settings', exact: true }).click();
  await expect(page.getByText('Shop settings saved.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();

  const card = page.getByRole('button', { name: 'Goods received', exact: true });
  await expect(card).toBeVisible();
  await expect(card).toContainText('No deliveries recorded today');
  await expect(page.getByRole('button', { name: 'Record delivery', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: 'test-results/goods-home-1280.png', fullPage: true });
  await card.click();

  await expect(page.getByText('No deliveries yet', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Record delivery', exact: true }).click();
  await page.getByLabel('Supplier', { exact: true }).fill('Surat Textiles');
  await page.getByLabel('Transporter / courier', { exact: true }).fill('VRL Logistics');
  await page.getByLabel('LR / docket number', { exact: true }).fill('vrl-55/102');
  await page.getByRole('button', { name: 'One parcel more', exact: true }).click();
  await page.getByLabel('Number of parcels', { exact: true }).fill('4');
  await page.getByLabel('Bill number', { exact: true }).fill('ST/889');
  await page.getByLabel('Bill amount (₹)', { exact: true }).fill('48250');
  await page.getByRole('button', { name: 'Short', exact: true }).click();
  const save = page.getByRole('button', { name: 'Save delivery', exact: true });
  await save.click();
  await expect(page.getByText('Describe what is short or damaged.', { exact: true })).toBeVisible();
  await expect(page.getByText('Short on arrival', { exact: true })).toHaveCount(0);
  await page.getByLabel('What is short or damaged?', { exact: true }).fill('1 bundle missing');

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose from gallery', exact: true }).click();
  await (await chooser).setFiles(await billPhoto(page));
  await expect(page.getByLabel('Photo attached', { exact: true })).toBeVisible();
  await expect(save).toBeEnabled();
  await page.screenshot({ path: 'test-results/goods-form-1280.png', fullPage: true });
  await save.click();

  // Saving opens the delivery so the person sees exactly what was stored.
  await expect(page.getByText('Short on arrival', { exact: true })).toBeVisible();
  await expect(page.getByText('1 bundle missing', { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel('LR / docket number: vrl-55/102', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Bill amount: ₹48,250.00', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Delivery photo').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/goods-detail-1280.png', fullPage: true });
  await page.getByRole('button', { name: 'Open photo 1', exact: true }).click();
  await expect(page.getByText('Photo 1 of 1', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close photo', exact: true }).click();

  await page.getByRole('button', { name: 'Edit delivery', exact: true }).click();
  await expect(page.getByLabel('Supplier', { exact: true })).toHaveValue('Surat Textiles');
  await page.getByRole('button', { name: 'One parcel fewer', exact: true }).click();
  await expect(page.getByLabel('Number of parcels', { exact: true })).toHaveValue('3');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByText('Change history', { exact: true })).toBeVisible();
  await expect(page.getByText('Parcels: 4 → 3', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Open delivery from Surat Textiles' }),
  ).toBeVisible();
  await expect(page.getByText('VRL Logistics · LR vrl-55/102', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Delivery condition: With problems, 1', exact: true }),
  ).toBeVisible();
  // LR search ignores spaces, dashes and case, as people type it differently from the slip.
  await page.getByLabel('Search deliveries', { exact: true }).fill('VRL55 102');
  await expect(page.getByText('Searching all dates.', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Open delivery from Surat Textiles' }),
  ).toBeVisible();
  await page.getByLabel('Search deliveries', { exact: true }).fill('');
  await expect(page.getByRole('button', { name: 'Last 7 days', exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/goods-list-1280.png', fullPage: true });

  // A second entry with the same LR warns instead of silently duplicating.
  await page.getByRole('button', { name: 'Record delivery', exact: true }).click();
  await page.getByLabel('LR / docket number', { exact: true }).fill('VRL 55-102');
  await expect(page.getByText('This LR number is already recorded', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();

  await page.getByRole('button', { name: 'Open delivery from Surat Textiles' }).click();
  await page.getByRole('button', { name: 'Delete delivery', exact: true }).click();
  const confirm = page.getByRole('button', { name: 'Confirm delete', exact: true });
  await expect(confirm).toHaveAttribute('aria-disabled', 'true');
  await page.getByLabel('Reason for deleting', { exact: true }).fill('Entered twice');
  await confirm.click();
  await expect(page.getByText('No deliveries yet', { exact: true })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Record delivery', exact: true }).click();
  await page.getByLabel('Supplier', { exact: true }).fill('Local Traders');
  await page.screenshot({ path: 'test-results/goods-form-390.png', fullPage: true });
});
