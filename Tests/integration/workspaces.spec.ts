import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const base = process.env.VECTOR_PLATFORM_URL;
const email = process.env.VECTOR_ADMIN_EMAIL;
const password = process.env.VECTOR_ADMIN_PASSWORD;
test.skip(!base || !email || !password, 'Requires a disposable platform with a test admin');

test('two isolated workspaces, live desktop revocation and persistent inventory', async ({
  browser,
  page: admin,
}) => {
  test.setTimeout(240000);
  const post = (page: Page, path: string, data = {}, id = '') =>
    page.request.post(base + '/api/v1/' + path, {
      data,
      headers: { Origin: base!, 'X-Vector-Workspace': id },
    });
  const get = (page: Page, path: string) => page.request.get(base + '/api/v1/' + path);
  const accounts: string[] = [];
  const action = (id: string, name: string) => post(admin, 'admin/users/' + id + '/' + name);
  async function wait(id: string, state: string) {
    await expect
      .poll(
        async () => {
          const { users } = await (await get(admin, 'admin/users')).json();
          const value = users.find((u: { id: string }) => u.id === id)?.state;
          if (value === 'failed') throw Error('Provisioning failed');
          return value;
        },
        { timeout: 90000, intervals: [500, 1000, 2000] },
      )
      .toBe(state);
  }
  async function member(page: Page) {
    const email = randomUUID() + '@example.invalid',
      password = randomUUID();
    const invitation = await post(admin, 'admin/invitations', { email });
    expect(invitation.status()).toBe(201);
    const { token } = await invitation.json();
    await page.goto(base + '/account/#invite=' + token);
    await page.getByLabel('Password').fill(password);
    const accepted = page.waitForResponse((r) => r.url().endsWith('/auth/accept'));
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    const { user } = await (await accepted).json();
    accounts.push(user.id);
    expect((await post(page, 'auth/accept', { token, password })).status()).toBe(404);
    return { id: user.id, email, password };
  }
  const a = await browser.newPage(),
    b = await browser.newPage();
  try {
    expect((await get(a, 'admin/users')).status()).toBe(401);
    expect(
      (
        await admin.request.post(base + '/api/v1/auth/login', {
          data: { email, password },
          headers: { Origin: 'https://other.invalid' },
        })
      ).status(),
    ).toBe(403);
    expect((await post(admin, 'auth/login', { email, password })).ok()).toBeTruthy();
    const [first, second] = await Promise.all([member(a), member(b)]);
    expect(first.id).not.toEqual(second.id);
    expect((await post(a, 'admin/users/' + second.id + '/stop')).status()).toBe(403);
    expect((await post(a, 'bridge', {}, second.id)).status()).toBe(403);
    expect((await post(admin, 'bridge', {}, first.id)).status()).toBe(403);
    await Promise.all(accounts.map((id) => wait(id, 'running')));
    await admin.goto(base + '/account/');
    await expect(admin.locator('#users')).toContainText(first.email);
    await admin.screenshot({ path: 'build/platform-admin.png' });
    const name = 'Fixture lamp ' + Date.now();
    await a.getByRole('button', { name: 'Add inventory' }).click();
    await a
      .locator('#inv-paste')
      .fill('Item,Qty,Cost,Asking,Minimum,Category,Condition\n' + name + ',1,40,80,60,Home,Good');
    await a.getByRole('button', { name: 'Preview rows' }).click();
    await a.getByRole('button', { name: 'Add 1 item', exact: true }).click();
    await expect(a.getByText(name).first()).toBeVisible();
    await expect(a.locator('.mp-sample').first()).toHaveText('Saved locally');
    await expect(b.getByRole('button', { name: 'Add inventory' })).toBeVisible();
    const load = async (page: Page, id: string) =>
      (await (await post(page, 'bridge', { id: 'probe', method: 'load', args: {} }, id)).json()).value.state;
    await expect.poll(() => load(a, first.id)).toContain(name);
    expect(await load(b, second.id)).not.toContain(name);
    // A ticket cannot be used from another session or replayed by its owner.
    const ticketPage = await a.request.get(base + '/desktop/');
    const socketPath = (await ticketPage.text()).match(/\/desktop\/ws\/[a-f0-9]{64}/)![0];
    const tryDesktop = (page: Page) => page.evaluate(path => new Promise<boolean>(resolve => {
      const connection = new WebSocket(path);
      connection.onopen = () => { connection.close(); resolve(true); };
      connection.onerror = () => resolve(false);
    }), pathForSocket(socketPath));
    function pathForSocket(path: string) { return base!.replace(/^http/, 'ws') + path; }
    expect(await tryDesktop(b)).toBe(false);
    expect(await tryDesktop(a)).toBe(true);
    expect(await tryDesktop(a)).toBe(false);
    await a.goto(base + '/desktop/');
    await expect(a.locator('#status')).toHaveText('Connected to Chromium', { timeout: 15000 });
    await expect(a.locator('canvas').first()).toBeVisible();
    expect((await action(first.id, 'suspend')).status()).toBe(202);
    await expect(a.locator('#status')).toHaveText('Disconnected', { timeout: 8000 });
    expect((await get(a, 'auth/me')).status()).toBe(401);
    expect((await post(a, 'auth/login', first)).status()).toBe(401);
    await wait(first.id, 'stopped');
    expect((await action(first.id, 'resume')).status()).toBe(202);
    expect((await action(second.id, 'stop')).status()).toBe(202);
    await wait(second.id, 'stopped');
    expect((await post(b, 'workspace/retry')).status()).toBe(409);
    await wait(first.id, 'running');
    expect((await post(a, 'auth/login', first)).status()).toBe(200);
    await a.goto(base + '/');
    await expect(a.getByText(name).first()).toBeVisible();
    await a.goto(base + '/desktop/');
    await expect(a.locator('#status')).toHaveText('Connected to Chromium', { timeout: 15000 });
    expect((await post(a, 'auth/logout')).status()).toBe(200);
    await expect(a.locator('#status')).toHaveText('Disconnected', { timeout: 8000 });
  } finally {
    await Promise.all([a.close(), b.close()]);
    await Promise.all(
      accounts.map(async (id) => {
        expect((await action(id, 'archive')).status()).toBe(202);
        await wait(id, 'stopped');
      }),
    );
  }
});
