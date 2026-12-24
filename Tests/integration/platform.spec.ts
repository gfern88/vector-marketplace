import { test, expect } from '@playwright/test';

const url = process.env.VECTOR_PLATFORM_URL;
const email = process.env.VECTOR_ADMIN_EMAIL;
const password = process.env.VECTOR_ADMIN_PASSWORD;
test.skip(!url || !email || !password, 'Set VECTOR_PLATFORM_URL, VECTOR_ADMIN_EMAIL and VECTOR_ADMIN_PASSWORD to run platform smoke tests.');

test('admin signs in, creates and revokes an invitation, then signs out', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(new URL('/account/', url!).href);
  await page.getByLabel('Email').fill(email!);
  await page.getByLabel('Password').fill(password!);
  await page.getByRole('button', {name:'Sign in', exact:true}).click();
  await expect(page.getByRole('heading', {name:'Manage workspaces'})).toBeVisible();
  const invitee = `platform-smoke-${Date.now()}@example.invalid`;
  await page.getByLabel('Email').fill(invitee);
  await page.getByRole('button', {name:'Create invitation'}).click();
  await expect(page.getByLabel('Invitation link')).toHaveValue(/\/account\/#invite=.+/);
  const row=page.locator('.row').filter({hasText:invitee});
  await expect(row).toBeVisible();
  await row.getByRole('button', {name:'Revoke'}).click();
  await expect(row).toContainText('Revoked');
  await page.getByRole('button', {name:'Sign out'}).click();
  await expect(page.getByRole('heading', {name:'Sign in to your workspace'})).toBeVisible();
  expect(errors).toEqual([]);
});

test('account view fits a mobile screen', async ({ page }) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto(new URL('/account/',url!).href);
  await expect(page.getByRole('heading',{name:'Sign in to your workspace'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Sign in',exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});

test('member sees failure and can retry provisioning', async ({ page }) => {
  let state = 'failed';
  await page.route('**/api/v1/auth/me', route => route.fulfill({json:{user:{id:'u',email:'member@example.invalid',role:'user',status:'active'}}}));
  await page.route('**/api/v1/workspace', route => route.fulfill({json:{state}}));
  await page.route('**/api/v1/workspace/retry', route => {state='starting'; return route.fulfill({json:{state}})});
  await page.goto(new URL('/account/',url!).href);
  await expect(page.getByRole('heading',{name:'Workspace needs attention'})).toBeVisible();
  await page.getByRole('button',{name:'Retry workspace'}).click();
  await expect(page.getByRole('heading',{name:'Starting your workspace'})).toBeVisible();
});

test('dashboard bridge carries workspace identity on every request', async ({ page }) => {
  await page.goto(new URL('/account/',url!).href);
  let header = '';
  await page.route('**/api/v1/bridge', route => {header=route.request().headers()['x-vector-workspace'] || ''; return route.fulfill({json:{id:'1',ok:true,value:{state:'',dataPath:'/data'},revision:0}})});
  await page.evaluate(() => { (window as any).VECTOR_PLATFORM=true; (window as any).VECTOR_WORKSPACE_ID='synthetic-workspace'; });
  await page.addScriptTag({path:'Web/linux.js'});
  await page.evaluate(() => new Promise<void>(resolve => {
    (window as any).vectorReceive = () => resolve();
    (window as any).webkit.messageHandlers.vector.postMessage({id:'1',method:'load',args:{}});
  }));
  expect(header).toBe('synthetic-workspace');
});
