import { test, expect } from '@playwright/test';

const base = process.env.VECTOR_UI_URL || 'http://127.0.0.1:3052';
test.use({ actionTimeout: 8000 });

test('Today reconciles the trip estimate and saves a separate local pickup plan', async ({ page }) => {
  const item = 'Day desk ' + Date.now();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const task = (title: string) =>
    page.locator('.day-row').filter({ hasText: item }).filter({ hasText: title });
  const hero = page.locator('.day-hero');
  const save = async (action: string, matches: (row: any, photos: Record<string, string>) => boolean) => {
    const [response] = await Promise.all([
      page.waitForResponse((r) => {
        if (!r.url().endsWith('/api/v1/bridge')) return false;
        const body = r.request().postDataJSON();
        if (body?.method !== 'save') return false;
        const { rows, photos } = JSON.parse(body.args.state);
        return rows.some((row: any) => row.name === item && matches(row, photos));
      }, { timeout: 8000 }),
      button(action).click(),
    ]);
    expect(response.ok(), action + ' returned HTTP ' + response.status()).toBeTruthy();
    expect(await response.json()).toMatchObject({ ok: true, value: { saved: true } });
  };
  await page.goto(base);
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await button('Location & costs').click();
  const prefs = page.locator('#au-settings');
  await prefs.locator('[name=custom]').uncheck();
  await prefs.locator('[name=homeSearch]').fill('Perth WA 6000');
  await prefs.locator('[name=home]').selectOption({ label: 'Perth, WA 6000' });
  await expect(prefs.locator('[name=timezone]')).toHaveValue('Australia/Perth');
  await prefs.locator('[name=radius]').fill('30');
  await prefs.locator('[name=pickup]').check();
  await prefs.locator('button[type=submit]').click();
  await expect(prefs.locator('[data-saved]')).toContainText('Saved');
  await page.locator('#au-dialog [data-close]').click();
  await expect(page.locator('.day-area')).toContainText('Perth');
  await button('Inventory').click();
  await button('Cards').click();
  await button('Add inventory').click();
  await page
    .locator('#inv-paste')
    .fill('Item,Qty,Cost,Asking,Minimum,Category,Condition\n' + item + ',1,180,360,200,Home,Good');
  await button('Preview rows').click();
  await button('Add 1 item').click();
  await button('Today').click();
  if (!(await hero.innerText()).includes(item)) await task('Review pickup costs').click();
  await button('Calculate travel').click();
  const deal = page.locator('#au-estimate');
  await deal.locator('[name=method]').selectOption('petrol');
  for (const [name, value] of Object.entries({
    resale: 360,
    purchase: 180,
    other: 0,
    minProfit: 0,
    roi: 0,
    maxOffer: 250,
    itemCount: 1,
    outbound: 20,
    return: 20,
    energy: 10,
    energyPrice: 3,
  }))
    await deal.locator('[name=' + name + ']').fill(String(value));
  await button('Calculate deal').click();
  await button('Save travel to selected items').click();
  await expect(deal.getByText('Saved to 1 item')).toBeVisible();
  await page.locator('#au-dialog [data-close]').click();
  if (!(await hero.innerText()).includes(item)) await task('Review pickup costs').click();
  await expect(hero.locator('output')).toHaveText('$168.00');
  await save('Confirm estimate', (row) => !!row.costReview);
  await page.reload();
  await expect(page.locator('.day-hero')).toBeVisible();
  await expect(task('Review pickup costs')).toHaveCount(0);
  if (!(await hero.locator('input[name=pickupTime]').count())) await task('Set a pickup time').click();
  const field = page.getByLabel(/Pickup time · Australia\/Perth/);
  await field.fill('2000-01-01T10:00');
  await button('Save pickup time').click();
  await expect(hero.getByRole('alert')).toContainText('future');
  const date = new Date().getUTCFullYear() + 2 + '-01-12';
  await field.fill(date + 'T14:30');
  await save('Save pickup time', (row) => row.pickupPlan?.at === date + 'T06:30:00.000Z');
  await page.setViewportSize({ width: 320, height: 800 });
  await button('Pickups').click();
  await page.reload();
  const row = page.locator('.day-plans article').filter({ hasText: item });
  await expect(row).toContainText('Australia/Perth');
  await row.getByText('Mark collected').click();
  await expect(row).toContainText('Collected');
  await button('Today').click();
  if (!(await hero.innerText()).includes(item)) await task('Add listing photos').click();
  await button('Add photo').click();
  await expect(page.locator('#inv-edit-photo')).toBeVisible();
  const image = await page.locator('#mp-title').screenshot();
  await page
    .locator('#inv-edit-photo')
    .setInputFiles({ name: 'test-item.png', mimeType: 'image/png', buffer: image });
  await save('Save item', (row, photos) => !!photos[row.photo]?.startsWith('data:image/'));
  await page.reload();
  await expect(page.locator('.inv-card').filter({ hasText: item })).toContainText('$12.00 · estimate');
  await button('Today').click();
  await expect(task('Add listing photos')).toHaveCount(0);
  await expect(hero.filter({ hasText: item })).toHaveCount(0);
  expect(errors).toEqual([]);
});
