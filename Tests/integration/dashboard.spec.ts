import { test, expect } from '@playwright/test';

const base = process.env.VECTOR_UI_URL || 'http://127.0.0.1:3052';

test('inventory can be added and remains after reload', async ({ page }) => {
  const name = `Preview lamp ${Date.now()}`;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(base);
  await expect(page.getByText('Linux local preview', { exact: false })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Facebook browser' })).toHaveAttribute(
    'href',
    '/desktop/',
  );
  await page.getByRole('button', { name: 'Inventory', exact: true }).click();
  await page.getByRole('button', { name: 'Add inventory' }).click();
  await page
    .locator('#inv-paste')
    .fill(`Item,Qty,Cost,Asking,Minimum,Category,Condition\n${name},1,40,80,60,Home,Good`);
  await page.getByRole('button', { name: 'Preview rows' }).click();
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/bridge') &&
      response.request().postDataJSON()?.method === 'save' &&
      response.ok(),
  );
  await page.getByRole('button', { name: 'Add 1 item', exact: true }).click();
  await saved;
  await expect(page.getByText(name).first()).toBeVisible();
  await expect(page.locator('.mp-sample').first()).toHaveText('Saved on host');
  await page.reload();
  await expect(page.getByText(name).first()).toBeVisible();
  await page.screenshot({ path: 'build/preview-desktop.png', fullPage: true });
  expect(errors).toEqual([]);
});

test('mobile inventory preview remains usable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base);
  await page.getByRole('button', { name: 'Workspace menu' }).click();
  await expect(page.getByRole('link', { name: 'Open Facebook browser' })).toBeVisible();
  await page.getByRole('button', { name: 'Inventory', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add inventory' })).toBeVisible();
  await page.screenshot({ path: 'build/preview-mobile.png', fullPage: true });
});

test('gateway requires authentication and the desktop opens a live noVNC display', async ({ page }) => {
  test.skip(!process.env.VECTOR_TEST_PASSWORD, 'Requires the isolated Compose fixture');
  for (const path of ['/', '/desktop/', '/desktop/vnc.html']) {
    expect((await fetch(base + path)).status).toBe(401);
  }
  await page.goto(base);
  await page.getByRole('link', { name: 'Open Facebook browser' }).click();
  await expect(page.locator('html')).toHaveClass(/noVNC_connected/, { timeout: 15000 });
  await expect(page.locator('canvas').first()).toBeVisible();
});

test('Australian preferences survive reload and travel costs reduce the AUD deal ceiling', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 920 });
  await page.goto(base);
  await page.getByRole('button', { name: 'Location & costs' }).click();
  const settings = page.locator('#au-settings');
  await settings.locator('[name=homeSearch]').fill('Perth WA 6000');
  await settings.locator('[name=home]').selectOption({ label: 'Perth, WA 6000' });
  await expect(settings.locator('[name=timezone]')).toHaveValue('Australia/Perth');
  await settings.locator('[name=radius]').fill('30');
  await settings.locator('[name=pickup]').check();
  await settings.locator('button[type=submit]').click();
  await expect(settings.locator('[data-saved]')).toContainText('Saved');
  await page.reload();
  await page.getByRole('button', { name: 'Location & costs' }).click();
  await expect(settings.locator('[name=home]')).toHaveValue('au:wa:6000:perth');
  await expect(settings.locator('[name=pickup]')).toBeChecked();
  await page.screenshot({ path: 'build/au-settings.png' });
  const deal = page.locator('#au-estimate');
  for (const [key, value] of Object.entries({
    resale: 180,
    purchase: 100,
    other: 10,
    minProfit: 35,
    roi: 30,
    maxOffer: 200,
    itemCount: 2,
    outbound: 10,
    return: 15,
    energy: 10,
    energyPrice: 2,
  })) {
    await deal.locator('[name=' + key + ']').fill(String(value));
    await expect(deal.locator('[name=' + key + ']')).toHaveValue(String(value));
  }
  const calculate = deal.getByRole('button', { name: 'Calculate deal' }),
    results = deal.locator('[data-result]');
  await calculate.click();
  await expect(results).toContainText('Profit A$67.50');
  await expect(results).toContainText('Maximum offer A$128.84');
  await page.screenshot({ path: 'build/au-costs.png' });
  await deal.locator('[name=method]').selectOption('delivery');
  await calculate.click();
  await expect(results).toContainText('Profit Unknown');
  await deal.locator('[name=fee]').fill('20');
  await calculate.click();
  await expect(results).toContainText('Profit A$60.00');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.locator('.au-panel').evaluate((el) => el.scrollWidth <= el.clientWidth))
    .toBe(true);
  await page.screenshot({ path: 'build/au-mobile.png' });
  await settings.locator('[name=custom]').check();
  await settings.locator('[name=locality]').fill('Example Point');
  await settings.locator('[name=region]').selectOption('NT');
  await settings.locator('[name=postcode]').fill('0800');
  await settings.locator('[name=timezone]').selectOption('Australia/Darwin');
  await settings.locator('button[type=submit]').click();
  await expect(settings.locator('[data-saved]')).toContainText('Saved');
  await page.reload();
  await page.getByRole('button', { name: 'Workspace menu' }).click();
  await page.getByRole('button', { name: 'Location & costs' }).click();
  await expect(settings.locator('[name=custom]')).toBeChecked();
  await expect(settings.locator('[name=postcode]')).toHaveValue('0800');
  await expect(deal.locator('[name=destination]')).toBeDisabled();
});

test('inventory travel actual persists and is counted once in sale profit', async ({ page }) => {
  const name = `Travel lamp ${Date.now()}`;
  await page.goto(base);
  await page.getByRole('button', { name: 'Inventory', exact: true }).click();
  await page.getByRole('button', { name: 'Cards', exact: true }).click();
  await page.getByRole('button', { name: 'Add inventory' }).click();
  await page
    .locator('#inv-paste')
    .fill(`Item,Qty,Cost,Asking,Minimum,Category,Condition\n${name},1,40,80,60,Home,Good`);
  await page.getByRole('button', { name: 'Preview rows' }).click();
  await page.getByRole('button', { name: 'Add 1 item', exact: true }).click();
  const card = page.locator('.inv-card').filter({ hasText: name });
  await card.getByRole('button', { name: 'Travel & profit' }).click();
  const deal = page.locator('#au-estimate');
  for (const [key, value] of Object.entries({
    resale: '80',
    purchase: '40',
    other: '0',
    minProfit: '0',
    roi: '0',
    maxOffer: '100',
  }))
    await deal.locator(`[name=${key}]`).fill(value);
  await deal.locator('[name=method]').selectOption('delivery');
  await deal.locator('[name=fee]').fill('22');
  await deal.locator('[name=feeType]').selectOption('actual');
  await deal.getByRole('button', { name: 'Calculate deal' }).click();
  await deal.getByRole('button', { name: 'Save travel to selected items' }).click();
  await expect(deal.getByText('Saved to 1 item')).toBeVisible();
  await page.locator('#au-dialog [data-close]').click();
  await expect(card.locator('.inventory-costs')).toContainText('$22.00 · actual');
  await page.waitForTimeout(500);
  await page.reload();
  await expect(page.locator('.inv-card').filter({ hasText: name }).locator('.inventory-costs')).toContainText(
    '$22.00 · actual',
  );
  await page
    .locator('.inv-card')
    .filter({ hasText: name })
    .getByRole('button', { name: 'Edit item' })
    .click();
  await page.getByRole('button', { name: 'Record sale' }).click();
  await page.locator('#native-sale').getByRole('button', { name: 'Record sale' }).click();
  await page.getByRole('button', { name: 'Sales' }).click();
  await expect(page.locator('#mp-business')).toContainText('$18');
  await page.getByLabel('Actual trip total (A$)').fill('25');
  await expect(page.locator('#mp-business')).toContainText('Recorded profit $18.00 → $15.00');
  await expect(page.locator('#mp-business')).toContainText('Travel $22.00 → $25.00');
  page.once('dialog', (dialog) => dialog.accept());
  const correction = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/bridge') &&
      response.request().postDataJSON()?.method === 'save' &&
      response.request().postDataJSON()?.args?.state?.includes('"travelCents":2500') &&
      response.ok(),
  );
  await page.getByRole('button', { name: 'Update trip total' }).click();
  await correction;
  await page.reload();
  await page.getByRole('button', { name: 'Sales' }).click();
  await expect(page.locator('#mp-business')).toContainText('$15');
});
