import { test, expect } from '@playwright/test';
const base = process.env.VECTOR_UI_URL || 'http://127.0.0.1:3052';
for (const width of [320, 390, 430])
  test(`inventory fits ${width}px viewport and exposes a usable table`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(base);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-AU');
    await expect(page.getByRole('button', { name: 'Selling rules' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Import my listings' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Inventory', exact: true }).click();
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    const name = `Layout item ${width} ${Date.now()}`;
    await page.getByRole('button', { name: 'Add inventory' }).click();
    await page
      .locator('#inv-paste')
      .fill(`Item,Qty,Cost,Asking,Minimum,Category,Condition\n${name},1,40,80,60,Home,Good`);
    await page.getByRole('button', { name: 'Preview rows' }).click();
    await expect(page.getByRole('columnheader', { name: 'Workflow' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Add 1 item', exact: true }).click();
    const card = page.locator('.inv-card').filter({ hasText: name });
    await expect(card).toBeVisible();
    await page.evaluate(() => scrollTo(0, 0));
    await expect(page.locator('.inv-card').first()).toBeInViewport({ ratio: 0.8 });
    await card.getByRole('button', { name: 'Edit item' }).click();
    await expect(page.locator('#pricing-research')).toBeHidden();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await page.getByRole('button', { name: 'Table', exact: true }).click();
    const scroll = page.locator('#mp-business .inv-scroll');
    await expect(scroll).toBeVisible();
    expect(await scroll.evaluate((el) => el.scrollWidth > el.clientWidth)).toBeTruthy();
    await scroll.scrollIntoViewIfNeeded();
    await scroll.focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => scroll.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    await scroll.evaluate((el) => (el.scrollLeft = el.scrollWidth));
    const sticky = scroll.locator('th').nth(1);
    await expect(sticky).toBeInViewport();
    await expect(scroll.locator('th').last()).toBeInViewport();
    expect(await sticky.evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
    expect(await scroll.evaluate((el) => getComputedStyle(el, '::before').content)).toContain('Swipe');
    await page.getByRole('button', { name: 'Cards', exact: true }).focus();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.matches(':focus-visible'))).toBeTruthy();
  });
