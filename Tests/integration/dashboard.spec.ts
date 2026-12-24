import { test, expect } from '@playwright/test';

const base = process.env.VECTOR_UI_URL || 'http://127.0.0.1:3052';

test('inventory can be added and remains after reload', async ({ page }) => {
  const name = `Preview lamp ${Date.now()}`;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(base);
  await expect(page.getByText('Linux local preview', { exact: false })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Facebook browser' })).toHaveAttribute('href', '/desktop/');
  await page.getByRole('button', { name: 'Add inventory' }).click();
  await page.locator('#inv-paste').fill(`Item,Qty,Cost,Asking,Minimum,Category,Condition\n${name},1,40,80,60,Home,Good`);
  await page.getByRole('button', { name: 'Preview rows' }).click();
  const saved = page.waitForResponse(response => response.url().endsWith('/api/v1/bridge') && response.request().postDataJSON()?.method === 'save' && response.ok());
  await page.getByRole('button', { name: 'Add 1 item', exact: true }).click();
  await saved;
  await expect(page.getByText(name).first()).toBeVisible();
  await expect(page.locator('.mp-sample').first()).toHaveText('Saved locally');
  await page.reload();
  await expect(page.getByText(name).first()).toBeVisible();
  await page.screenshot({ path: '/tmp/vector-terra-desktop.png', fullPage: true });
  expect(errors).toEqual([]);
});

test('mobile inventory preview remains usable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base);
  await expect(page.getByRole('link', { name: 'Open Facebook browser' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add inventory' })).toBeVisible();
  await page.screenshot({ path: '/tmp/vector-terra-mobile.png', fullPage: true });
});
