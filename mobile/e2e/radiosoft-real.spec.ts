import { expect, test } from '@playwright/test';
import { login } from './auth-helpers';
const api = `http://localhost:${process.env.HISHOB_E2E_API_PORT || '8001'}/api`;
const web = { 'X-Hishob-Client': 'web', Origin: 'http://localhost:8082' };

test('real preview owner confirms scope, pairs, sees negative bill and maps zero salesperson', async ({
  page,
  request,
}) => {
  await login(page, 'Owner', '+919855555092');
  await page.getByLabel('Shop name', { exact: true }).fill('Real contract fixture shop');
  await page.getByRole('button', { name: 'Create shop', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open Hishob', exact: true })).toBeVisible();
  const session = await (await page.request.get(api + '/auth/me')).json();
  const shop = session.memberships[0].shop.id;
  const scope = await (
    await page.request.post(`${api}/test-only/radiosoft-real/${shop}`, { headers: web })
  ).json();
  const workerResponse = await page.request.post(`${api}/shops/${shop}/workers`, {
    headers: web,
    data: { name: 'Mapped worker', mobile: '+919855555093' },
  });
  expect(workerResponse.ok()).toBeTruthy();
  await page
    .getByRole('button', { name: 'Live RadioSoft bills & collections', exact: true })
    .click();
  await page.getByRole('button', { name: 'Connection', exact: true }).click();
  await expect(page.getByLabel('Tracking starts: 2026-11-03', { exact: true })).toBeVisible();
  await page.getByLabel('Confirm source scope and tracking date').click();
  await page.getByRole('button', { name: 'Confirm setup', exact: true }).click();
  await expect(page.getByLabel('Status: Not paired', { exact: true })).toBeVisible();
  await expect(page.getByText('PC is unpaired. Open the Connection tab to pair it.')).toBeVisible();
  const pairReply = page.waitForResponse('**/radiosoft-real/pairing');
  await page.getByRole('button', { name: 'Create pairing code', exact: true }).click();
  const { code } = await (await pairReply).json();
  expect(code).toMatch(/^[0-9]{8}$/);
  await expect(page.getByLabel('Pairing code', { exact: true })).toHaveText(
    code.slice(0, 4) + ' ' + code.slice(4),
  );
  await expect(page.getByText('Enter this code on your shop PC.', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/real-pairing.png', fullPage: true });
  await page.getByRole('button', { name: 'Bills', exact: true }).click();
  await page.getByLabel('Bill date', { exact: true }).fill('2026-11-03');
  await expect(
    page.getByText('No imported bills for this date yet.', { exact: true }),
  ).toBeVisible();
  const credential = 'r'.repeat(43);
  expect(
    (
      await request.post(api + '/radiosoft/real-connector/pair', { data: { code, credential } })
    ).ok(),
  ).toBeTruthy();
  const headers = { Authorization: `Bearer ${credential}` };
  await page.getByRole('button', { name: 'Refresh imported bills', exact: true }).click();
  await expect(
    page.getByText('PC is disconnected. Check the shop PC and internet connection.').first(),
  ).toBeVisible();
  for (const healthStatus of ['SOURCE_UNAVAILABLE', 'OK']) {
    const reply = await request.post(api + '/radiosoft/real-connector/health', {
      headers,
      data: { status: healthStatus, pending_observations: 0, last_successful_source_read: null },
    });
    expect(reply.ok()).toBeTruthy();
    await page.getByRole('button', { name: 'Refresh imported bills', exact: true }).click();
    await expect(
      page
        .getByText(
          healthStatus === 'OK'
            ? 'Waiting for the first successful source read.'
            : 'Source read failed or is incomplete. Open the Connection tab for details.',
        )
        .first(),
    ).toBeVisible();
  }
  const refreshReply = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/shops/${shop}/radiosoft-real/refresh`) &&
      response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Refresh from shop PC', exact: true }).click();
  const { request_id: requestId } = await (await refreshReply).json();
  const command = await request.post(api + '/radiosoft/real-connector/command', {
    headers,
    data: {},
  });
  expect((await command.json()).scan_request_id).toBe(requestId);
  const completedScan = await request.post(api + '/radiosoft/real-connector/health', {
    headers,
    data: {
      status: 'OK',
      pending_observations: 0,
      last_successful_source_read: new Date().toISOString(),
      scan_request_ack: requestId,
    },
  });
  expect(completedScan.ok()).toBeTruthy();
  await expect(
    page.getByText('The latest-bills check finished. Older bills may still be catching up.', {
      exact: true,
    }),
  ).toBeVisible({ timeout: 10000 });
  const envelope = {
    version: 2,
    synthetic: false,
    mapping_version: 'real-display-v1',
    source_id: scope.source_id,
    generation: scope.generation,
    observed_at: new Date().toISOString(),
  };
  expect(
    (
      await request.post(api + '/radiosoft/real-connector/observations', {
        headers,
        data: {
          ...envelope,
          sequence: 1,
          kind: 'DIRECTORY',
          bill: null,
          people: [{ ref: '0', name: 'Zero salesperson' }],
        },
      })
    ).ok(),
  ).toBeTruthy();
  expect(
    (
      await request.post(api + '/radiosoft/real-connector/observations', {
        headers,
        data: {
          ...envelope,
          sequence: 2,
          kind: 'BILL',
          people: [],
          bill: {
            key: { invoice_no: '1', fyear: '2026 - 2027', invoice_type: 0, firm_code: 0 },
            business_date: '2026-11-03',
            net_amt: '-61',
            raw_header: { NetAmt: '-61', ExchangeAmt: '1800' },
            lines: [
              {
                raw: { SLNo: 0, NetAmt: '1739' },
                salesperson_ref: '0',
                salesperson_name: 'Zero salesperson',
                attribution_status: 'RESOLVED_LOOKUP',
              },
            ],
          },
        },
      })
    ).ok(),
  ).toBeTruthy();
  // Polling imports without leaving the empty daily screen.
  await expect(page.getByText('Amount owed to customer: ₹61', { exact: true })).toBeVisible({
    timeout: 25000,
  });
  const negativeBill = page.getByTestId('real-bill-card-1');
  await expect(negativeBill.getByRole('button', { name: 'Mark paid without method' })).toHaveCount(
    0,
  );
  expect(
    (
      await request.post(api + '/radiosoft/real-connector/observations', {
        headers,
        data: {
          ...envelope,
          sequence: 3,
          kind: 'BILL',
          people: [],
          bill: {
            key: { invoice_no: '2', fyear: '2026 - 2027', invoice_type: 0, firm_code: 0 },
            business_date: '2026-11-03',
            net_amt: '100.00',
            raw_header: { NetAmt: '100.00' },
            lines: [],
          },
        },
      })
    ).ok(),
  ).toBeTruthy();
  const secondBill = page.getByTestId('real-bill-card-2');
  await expect(secondBill).toBeVisible({ timeout: 25000 });
  await expect(page.getByText('RadioSoft bill total', { exact: true })).toBeVisible();
  await expect(page.getByText('₹39.00', { exact: true })).toBeVisible();
  const billOrder = await page
    .locator('[data-testid^="real-bill-card-"]')
    .evaluateAll((cards) => cards.map((card) => card.getAttribute('data-testid')));
  expect(billOrder).toEqual(['real-bill-card-2', 'real-bill-card-1']);
  await secondBill.getByRole('button', { name: 'Split payment', exact: true }).click();
  await secondBill.getByLabel('Cash amount', { exact: true }).fill('10');
  await secondBill.getByLabel('UPI amount', { exact: true }).fill('15');
  await secondBill.getByRole('button', { name: 'Record payment', exact: true }).click();
  await expect(secondBill.getByText('Partially paid', { exact: true })).toBeVisible({
    timeout: 15000,
  });
  await secondBill.getByRole('button', { name: 'Open bill 2', exact: true }).click();
  const billDialog = page.getByRole('dialog');
  await expect(billDialog.getByText('Partially paid', { exact: true })).toBeVisible({
    timeout: 15000,
  });
  await expect(
    billDialog.getByLabel('Bill amount ₹100.00 · Collected ₹25.00 · Pending ₹75.00', {
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Close bill', exact: true }).click();
  await secondBill.getByRole('button', { name: 'UPI', exact: true }).click();
  await secondBill.getByRole('button', { name: 'Use full balance', exact: true }).click();
  await expect(secondBill.getByLabel('Receiving now', { exact: true })).toHaveValue('75.00');
  await secondBill.getByRole('button', { name: 'Record payment', exact: true }).click();
  await expect(secondBill.getByText('Paid', { exact: true })).toBeVisible({ timeout: 15000 });
  await secondBill.getByRole('button', { name: 'Open bill 2', exact: true }).click();
  const paidBillDialog = page.getByRole('dialog');
  await expect(paidBillDialog.getByText('Paid', { exact: true })).toBeVisible();
  await expect(
    paidBillDialog.getByLabel('Bill amount ₹100.00 · Collected ₹100.00 · Pending ₹0.00', {
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Close bill', exact: true }).click();
  expect(
    (
      await request.post(api + '/radiosoft/real-connector/observations', {
        headers,
        data: {
          ...envelope,
          sequence: 4,
          kind: 'BILL',
          people: [],
          bill: {
            key: { invoice_no: '3', fyear: '2026 - 2027', invoice_type: 0, firm_code: 0 },
            business_date: '2026-11-03',
            net_amt: '50.00',
            raw_header: { NetAmt: '50.00' },
            lines: [],
          },
        },
      })
    ).ok(),
  ).toBeTruthy();
  const thirdBill = page.getByTestId('real-bill-card-3');
  await expect(thirdBill).toBeVisible({ timeout: 15000 });
  // Marking paid without a method is a deliberate exception, so it lives in the bill sheet.
  await expect(thirdBill.getByRole('button', { name: 'Mark paid without method' })).toHaveCount(0);
  await thirdBill.getByRole('button', { name: 'Open bill 3', exact: true }).click();
  const thirdDialog = page.getByRole('dialog');
  await thirdDialog.getByRole('button', { name: 'Mark paid without method' }).click();
  await expect(
    thirdDialog.getByText('Marked paid · method not recorded', { exact: true }),
  ).toBeVisible({ timeout: 15000 });
  // The method can be assigned later without changing the amount.
  await thirdDialog.getByRole('button', { name: 'Assign payment method', exact: true }).click();
  await thirdDialog.getByRole('button', { name: 'UPI', exact: true }).click();
  await thirdDialog
    .getByLabel('How was this confirmed?', { exact: true })
    .fill('Checked UPI app statement');
  await thirdDialog.getByRole('button', { name: 'Save method', exact: true }).click();
  await expect(thirdDialog.getByText('UPI ₹50.00', { exact: true })).toBeVisible({
    timeout: 15000,
  });
  await page.getByRole('button', { name: 'Close bill', exact: true }).click();
  await expect(thirdBill.getByText('Paid', { exact: true })).toBeVisible({ timeout: 15000 });
  await page.screenshot({ path: 'test-results/real-bills.png', fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: 'test-results/real-bills-1280.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open bill 1', exact: true }).click();
  await expect(
    page.getByText('Sold by Zero salesperson · RadioSoft code 0', { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: 'test-results/real-bill-detail.png', fullPage: true });
  await page.getByRole('button', { name: 'Close bill', exact: true }).click();
  await page.getByRole('button', { name: 'Staff links', exact: true }).first().click();
  await page.getByRole('button', { name: 'Link to staff', exact: true }).click();
  await page.getByLabel('Search staff', { exact: true }).fill('Mapped');
  await page.getByRole('button', { name: /^Mapped worker ·/ }).click();
  await expect(page.getByText('Not linked yet', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/real-link-editor.png', fullPage: true });
  await page.getByRole('button', { name: 'Save link', exact: true }).click();
  await expect(
    page.getByText('No salespeople need linking. New source entries will appear here.', {
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole('button', { name: /^Link status: Linked/ }).click();
  await expect(page.getByText('Mapped worker', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/real-links.png', fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: 'test-results/real-links-1280.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: 'Record payment', exact: true })).toHaveCount(0);
  // Bill 1 arrived before the link, so its item stays uncredited (attribution is frozen).
  await page.getByRole('button', { name: 'Sales by staff', exact: true }).click();
  await page.getByRole('button', { name: 'Custom range', exact: true }).click();
  await page.getByLabel('From', { exact: true }).fill('2026-11-03');
  await page.getByLabel('To', { exact: true }).fill('2026-11-03');
  await expect(
    page.getByRole('button', { name: 'Zero salesperson · ₹1739.00', exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: 'test-results/real-sales.png', fullPage: true });
  await page.getByRole('button', { name: /back/i }).first().click();
  await page
    .getByRole('button', { name: 'Live RadioSoft bills & collections', exact: true })
    .click();
  await page.getByRole('button', { name: 'Connection', exact: true }).click();
  await page.getByRole('button', { name: 'Stop and revoke connector', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Confirm revoke', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm revoke', exact: true }).click();
  await expect(page.getByLabel('Status: Stopped', { exact: true })).toBeVisible();
});

test('status failure stays visible, retries, and access rejection hides protected data', async ({
  page,
}) => {
  await login(page, 'Owner', '+919855555094');
  await page.getByLabel('Shop name', { exact: true }).fill('Real retry fixture shop');
  await page.getByRole('button', { name: 'Create shop', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open Hishob', exact: true })).toBeVisible();
  const session = await (await page.request.get(api + '/auth/me')).json();
  const shop = session.memberships[0].shop.id;
  await page.request.post(`${api}/test-only/radiosoft-real/${shop}`, { headers: web });
  let failure = 503;
  await page.route('**/radiosoft-real/status', async (route) => {
    if (failure)
      await route.fulfill({ status: failure, json: { detail: 'Fixture status failure' } });
    else await route.continue();
  });
  await page.reload();
  await expect(
    page.getByText('RadioSoft status is unavailable. Eligibility could not be checked.'),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Live RadioSoft bills & collections', exact: true }),
  ).toHaveCount(0);
  failure = 0;
  await page.getByRole('button', { name: 'Retry RadioSoft status', exact: true }).click();
  await page
    .getByRole('button', { name: 'Live RadioSoft bills & collections', exact: true })
    .click();
  await page.getByRole('button', { name: 'Connection', exact: true }).click();
  await expect(page.getByLabel('Tracking starts: 2026-11-03', { exact: true })).toBeVisible();
  failure = 503;
  await page.getByRole('button', { name: 'Refresh connection', exact: true }).click();
  await expect(
    page.getByText(
      'Connection status could not refresh. Showing previously authorized data; it may be stale.',
    ),
  ).toBeVisible();
  failure = 0;
  await page.getByRole('button', { name: 'Refresh connection', exact: true }).click();
  await expect(page.getByLabel('Tracking starts: 2026-11-03', { exact: true })).toBeVisible();
  failure = 403;
  await page.getByRole('button', { name: 'Refresh connection', exact: true }).click();
  await expect(
    page.getByText('RadioSoft preview access was rejected. No preview data is shown.'),
  ).toBeVisible();
  await expect(page.getByLabel('Tracking starts: 2026-11-03', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Confirm setup', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /back/i }).first().click();
  await expect(
    page.getByText('RadioSoft preview access was rejected. No preview data is shown.'),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Live RadioSoft bills & collections', exact: true }),
  ).toHaveCount(0);
});

test('Today follows the shop date; PC failures show diagnostics without hiding imported data', async ({
  page,
  request,
}) => {
  await login(page, 'Owner', '+919855555097');
  await page.getByLabel('Shop name', { exact: true }).fill('Fast refresh fixture');
  await page.getByRole('button', { name: 'Create shop', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open Hishob', exact: true })).toBeVisible();
  const session = await (await page.request.get(api + '/auth/me')).json();
  const shop = session.memberships[0].shop.id;
  const base = `${api}/shops/${shop}/radiosoft-real`;
  const scope = await (
    await page.request.post(`${api}/test-only/radiosoft-real/${shop}`, { headers: web })
  ).json();
  expect(
    (
      await page.request.post(base + '/setup', {
        headers: web,
        data: { scope, confirm_source_and_scope: true },
      })
    ).ok(),
  ).toBeTruthy();
  const { code } = await (
    await page.request.post(base + '/pairing', { headers: web, data: {} })
  ).json();
  const credential = 't'.repeat(43);
  expect(
    (
      await request.post(api + '/radiosoft/real-connector/pair', { data: { code, credential } })
    ).ok(),
  ).toBeTruthy();
  await page.clock.install({ time: new Date('2026-11-09T18:29:40Z') });
  await page
    .getByRole('button', { name: 'Live RadioSoft bills & collections', exact: true })
    .click();
  await expect(page.getByLabel('Bill date', { exact: true })).toHaveValue('2026-11-09');
  await page.clock.setSystemTime(new Date('2026-11-09T18:30:01Z'));
  await expect(page.getByLabel('Bill date', { exact: true })).toHaveValue('2026-11-10');
  // A deliberately selected old day stays put while Today rolls forward.
  await page.getByLabel('Bill date', { exact: true }).fill('2026-11-03');
  await page.clock.setSystemTime(new Date('2026-11-10T18:30:01Z'));
  await expect(page.getByLabel('Bill date', { exact: true })).toHaveValue('2026-11-03');
  const reply = page.waitForResponse(
    (response) => response.url() === base + '/refresh' && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Refresh from shop PC', exact: true }).click();
  const { request_id } = await (await reply).json();
  const health = await request.post(api + '/radiosoft/real-connector/health', {
    headers: { Authorization: `Bearer ${credential}` },
    data: {
      status: 'SOURCE_UNAVAILABLE',
      pending_observations: 0,
      scan_request_failed: request_id,
      source_error: 'SQLSTATE_28000',
      connector_version: '0.3.0',
    },
  });
  expect(health.ok()).toBeTruthy();
  await expect(
    page.getByText(
      'The PC could not finish reading RadioSoft. Open the Connection tab for the source error; imported bills remain available.',
      { exact: true },
    ),
  ).toBeVisible({ timeout: 8000 });
  await expect(
    page.getByText('The latest-bills check finished. Older bills may still be catching up.', {
      exact: true,
    }),
  ).toHaveCount(0);
  await page.getByRole('button', { name: 'Connection', exact: true }).click();
  await expect(page.getByLabel('PC source error: SQLSTATE_28000', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Connector version: 0.3.0', { exact: true })).toBeVisible();
});
