import { test, expect, type Page } from '@playwright/test';

const base = process.env.VECTOR_UI_URL || 'http://127.0.0.1:3052';

// The application still builds and hydrates its normal snapshots. Intercept the bridge
// so scenarios cannot pick up another test's tasks or write to a real workspace.
async function fixture(page: Page, kind = 'estimate', shared = false) {
  let state = '';
  let revision = 0;
  await page.route('**/api/v1/bridge', async route => {
    const { method, args } = route.request().postDataJSON();
    if (method === 'save') {
      state = args.state;
      revision++;
    }
    const value = method === 'load' ? {state, timezone:'Australia/Perth'} :
      method === 'australia' ? {settings:{timezone:'Australia/Perth'}} : {};
    await route.fulfill({json:{ok:true, value, revision}});
  });
  await page.goto(base);
  await page.locator('.day-empty').waitFor();
  const snapshot = await page.evaluate(() => JSON.parse((window as any).vectorSnapshot()));
  snapshot.inventoryMode = 'review';
  snapshot.rows = ['Turntable', 'Desk'].map((name, index) => ({
    name, id:index+1, sku:'R'+index, view:'Stock', stockTracked:true, qty:1, policy:'store',
    category:'Home', condition:'Good', location:'Perth', detail:'', photo:'', url:'',
    ask:360, minimum:200, offer:180, costs:0, resale:360, costKnown:true,
    travel:{kind, group: shared ? 'both' : name, tripCents:shared ? 2400 : 1200, shareCents:1200,
      profile:{method:'petrol', outboundMetres:20000, returnMetres:20000, recorded:{[kind]:1200}}},
  }));
  state = JSON.stringify(snapshot);
  await page.reload();
  await expect(page.locator('.deal-summary output')).toHaveText('$168.00');
  return () => JSON.parse(state).rows;
}

test('deal drafts survive task switching, commit in cents and preserve the asking price', async ({page}) => {
  const read = await fixture(page);
  const button = (name:string) => page.getByRole('button',{name,exact:true});
  const hero = page.locator('.day-hero');
  const profit = hero.locator('output');
  const select = (name:string) => page.locator('.day-row').filter({hasText:name}).filter({hasText:'Review pickup costs'}).click();
  await expect(page.locator('.day-heading h1')).toHaveCSS('font-weight','700');
  await expect(hero.locator('h2')).toHaveCSS('font-weight','600');
  await expect(hero.locator('.deal-label')).toHaveCSS('font-weight','500');
  await expect(hero.locator('[data-delta]')).toHaveCSS('font-weight','400');
  expect(await page.evaluate(async () => (await document.fonts.load('700 36px "Familjen Grotesk"')).length)).toBeGreaterThan(0);
  await hero.getByRole('slider').first().press('Home');
  await expect(profit).toHaveText('−$192.00');
  await expect(button('Save estimate')).toBeDisabled();
  await select('Desk');
  await expect(profit).toHaveText('$168.00');
  await select('Turntable');
  await expect(profit).toHaveText('−$192.00');
  await button('Reset changes').click();
  await button('Edit costs').click();
  const fields=hero.getByRole('spinbutton');
  await fields.nth(1).fill('182.505');
  await expect(button('Confirm estimate')).toBeDisabled();
  for (const [k,amount] of ['365.01','182.50','13.02','1.25'].entries()) await fields.nth(k).fill(amount);
  await expect(profit).toHaveText('$168.24');
  await expect(hero.locator('[data-break]')).toHaveText('Break-even price $196.77');
  expect(read()[0].offer).toBe(180);
  await button('Save estimate').click();
  await expect.poll(()=>read()[0].offer).toBe(182.50);
  expect(read()[0]).toMatchObject({ask:360, minimum:200, resale:365.01, costs:1.25,
    travel:{kind:'estimate',tripCents:1302,shareCents:1302,profile:{recorded:{estimate:1302}}}});
  await page.reload();
  await expect(profit).toHaveText('$168.24');
  await button('Travel & profit').click();
  await expect(page.getByLabel(/Use saved trip estimate/)).toBeChecked();
  await page.locator('#au-dialog [data-close]').click();
  await button('Confirm estimate').click();
  await expect.poll(()=>read()[0].costReview).toBeTruthy();
  await page.setViewportSize({width:320,height:800});
  await button('Inventory').click();
  const filter=page.getByLabel('Review status');
  await filter.selectOption('Reviewed');
  await expect(page.locator('.review-total')).toContainText('1 shown · Estimated profit $168.24');
  await page.locator('.review-list button').click();
  await button('Set pickup time').click();
  const date = (new Date().getUTCFullYear()+2)+'-03-01';
  await page.locator('[name=pickupTime]').fill(date+'T10:30');
  await button('Save pickup time').click();
  await expect.poll(()=>read()[0].pickupPlan?.at).toBe(date+'T02:30:00.000Z');
  await button('Back to inventory').click();
  await expect(page.locator('.review-list button')).toBeFocused();
  await page.locator('.review-list button').click();
  await button('Edit item').click();
  await page.locator('#inv-edit input[name=name]').fill('Revised turntable');
  await button('Save item').click();
  await expect.poll(()=>read()[0].name).toBe('Revised turntable');
  expect(read()[0].resale).toBe(365.01);
  await button('Test prices').click();
  await expect(profit).toHaveText('$168.24');
  await expect(hero).toContainText('Revised turntable');
  await expect(page.locator('body')).toHaveCSS('font-family',/Familjen Grotesk/);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
});

for (const scenario of ['actual','quote','shared']) {
  test('previewing travel leaves '+scenario+' accounting intact', async ({page}) => {
    const read=await fixture(page, scenario==='shared'?'estimate':scenario, scenario==='shared');
    const slider=page.getByRole('slider',{name:'Travel costs in AUD'});
    await slider.press('ArrowRight');
    await expect(page.locator('output')).toHaveText('$167.99');
    await expect(page.getByRole('button',{name:'Save & continue'})).toBeDisabled();
    await page.getByRole('button',{name:'Reset travel'}).click();
    await expect(page.locator('output')).toHaveText('$168.00');
    await page.getByRole('slider',{name:'Purchase price in AUD'}).press('ArrowRight');
    await page.getByRole('button',{name:'Save & continue'}).click();
    await expect.poll(()=>read()[0].offer).toBe(180.01);
    expect(read().map((row:any)=>row.travel.shareCents)).toEqual([1200,1200]);
    expect(read()[0].travel.kind).toBe(scenario==='shared'?'estimate':scenario);
  });
}
