import { test, expect, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
    const adminId = (await (await get(admin, 'auth/me')).json()).user.id;
    expect((await post(admin, 'connections/calendar', { action: 'status' }, adminId)).status()).toBe(403);
    expect((await post(a, 'connections/cli', { action: 'status' }, second.id)).status()).toBe(403);
    expect((await post(a, 'connections/calendar', { action: 'status' }, second.id)).status()).toBe(403);
    const credential = {
      action: 'save',
      provider: 'openai',
      source: 'personal',
      model: 'fixture-model',
      apiKey: randomUUID(),
      dailyCap: 3,
    };
    expect((await post(a, 'connections/ai', { ...credential, source: 'shared' }, first.id)).ok()).toBeFalsy();
    expect((await post(a, 'connections/ai', credential, first.id)).ok()).toBeTruthy();
    const status = async (page: Page, id: string) =>
      (await (await post(page, 'connections/ai', { action: 'status' }, id)).json()).connections;
    expect(await status(b, second.id)).toEqual([]);
    const own = await status(a, first.id);
    expect(own[0].model).toBe('fixture-model');
    expect(JSON.stringify(own)).not.toContain(credential.apiKey);
    expect(
      (
        await post(
          a,
          'connections/ai',
          { action: 'automaticPrompt', requestId: randomUUID(), prompt: 'blocked' },
          first.id,
        )
      ).status(),
    ).toBe(403);
    expect(
      (await post(a, 'connections/ai', { action: 'saveSharedCap', dailyCapCents: 9 }, first.id)).ok(),
    ).toBeFalsy();
    const panel = a;
    await panel.goto(base + '/account/integrations.html');
    await expect(panel.locator('#cli-cards .integration-badge')).toHaveText(['Unavailable', 'Unavailable'], {
      timeout: 15000,
    });
    await expect(panel.locator('#calendars')).toContainText('Google Calendar');
    await expect(panel.locator('#calendars')).toContainText('Microsoft Outlook');
    await expect(panel.locator('#api-connections input[name=model]').first()).toHaveValue('fixture-model');
    // Exercise the mobile controls without sending any credentials to a live provider.
    await expect(panel.locator('#alerts')).toBeVisible();
    const push = await post(a, 'alerts', { action: 'status' }, first.id);
    expect((await push.json()).publicKey).toHaveLength(87);
    const api = panel.locator('#api-connections article').first();
    await panel.setViewportSize({ width: 390, height: 844 });
    await api.locator('[name=baseUrl]').fill('https://example.invalid/v1');
    await api.locator('[name=protocol]').selectOption('chat');
    await api.locator('[name=apiKey]').fill('synthetic-key');
    const testRoute = '**/api/v1/connections/ai';
    await panel.route(testRoute, async (route) => {
      const { action, protocol, baseUrl } = route.request().postDataJSON();
      if (!['test', 'models'].includes(action)) return route.continue();
      expect(protocol).toBe('chat');
      expect(baseUrl).toBe('https://example.invalid/v1');
      return route.fulfill({ json: action === 'test' ? { count: 1 } : { models: ['org/model:latest'] } });
    });
    await api.getByRole('button', { name: 'Test connection' }).click();
    await expect(api.locator('[data-result]')).toContainText('Connected');
    await api.getByRole('button', { name: 'Fetch models' }).click();
    await api.locator('[name=catalog]').selectOption('org/model:latest');
    await expect(api.locator('[name=model]')).toHaveValue('org/model:latest');
    await api.getByRole('button', { name: 'Save connection' }).click();
    await expect(api.locator('[name=apiKey]')).toHaveValue('');
    await expect(api.locator('.integration-details')).toContainText('org/model:latest');
    await panel.unroute(testRoute);
    const cliRoute = '**/api/v1/connections/cli';
    let linked = false;
    await panel.route(cliRoute, async (route) => {
      const { action } = route.request().postDataJSON();
      if (action === 'connectKey') linked = true;
      if (action === 'logout') linked = false;
      return route.fulfill({
        json:
          action === 'deviceStart'
            ? { code: 'ABCD-EFGH', id: 'session' }
            : action === 'deviceCheck'
              ? { state: 'pending' }
              : { codex: false, claude: linked, claudeApi: linked },
      });
    });
    await panel.getByRole('button', { name: 'Connect Codex' }).click();
    await expect(panel.locator('[data-code]').first()).toHaveText('ABCD-EFGH');
    await panel.locator('[data-cancel]').first().click();
    await expect(panel.locator('[data-code]').first()).toBeHidden();
    await panel.locator('#cli-cards input:visible').fill('synthetic-cli-key');
    await panel.getByRole('button', { name: 'Connect Claude Code' }).click();
    await expect(panel.locator('#cli-cards')).toContainText('Connected with your Anthropic API key');
    await panel.locator('#cli-cards [data-logout]:visible').click();
    await expect(panel.getByRole('button', { name: 'Connect Claude Code' })).toBeVisible();
    await panel.unroute(cliRoute);
    const automation = panel.locator('#automation-form');
    await expect(automation.locator('[name=enabled]')).not.toBeChecked();
    await automation.locator('[name=primary]').selectOption('openai:personal');
    await automation.locator('[name=dailyCap]').fill('1.25');
    await automation.locator('[name=enabled]').check();
    await automation.getByRole('button').click();
    await expect(panel.locator('#integration-status')).toContainText('AI review settings saved');
    await panel.setViewportSize({ width: 390, height: 844 });
    expect(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await panel.screenshot({ path: 'build/integrations-mobile.png', fullPage: true });
    await a.setViewportSize({ width: 1280, height: 800 });
    await a.goto(base + '/');
    expect(
      (
        await post(
          a,
          'connections/ai',
          { action: 'remove', provider: 'openai', source: 'personal' },
          first.id,
        )
      ).ok(),
    ).toBeTruthy();
    const name = 'Fixture lamp ' + Date.now();
    await a.getByRole('button', { name: 'Inventory', exact: true }).click();
    await a.getByRole('button', { name: 'Add inventory' }).click();
    await a
      .locator('#inv-paste')
      .fill('Item,Qty,Cost,Asking,Minimum,Category,Condition\n' + name + ',1,40,80,60,Home,Good');
    await a.getByRole('button', { name: 'Preview rows' }).click();
    await a.getByRole('button', { name: 'Add 1 item', exact: true }).click();
    await expect(a.getByText(name).first()).toBeVisible();
    await expect(a.locator('.mp-sample').first()).toHaveText('Saved on host');
    await b.getByRole('button', { name: 'Inventory', exact: true }).click();
    await expect(b.getByRole('button', { name: 'Add inventory' })).toBeVisible();
    const load = async (page: Page, id: string) =>
      (await (await post(page, 'bridge', { id: 'probe', method: 'load', args: {} }, id)).json()).value.state;
    await expect.poll(() => load(a, first.id)).toContain(name);
    expect(await load(b, second.id)).not.toContain(name);
    const worker = (page: Page, id: string, args: object) =>
      post(page, 'bridge', { id: 'search', method: 'worker', args }, id);
    const queue = async (page: Page, id: string) =>
      (await (await worker(page, id, { action: 'status' })).json()).value;
    expect((await worker(a, second.id, { action: 'status' })).status()).toBe(403);
    expect((await worker(a, first.id, { action: 'enqueue', query: 'No consent' })).status()).toBe(400);
    expect((await worker(a, first.id, { action: 'send' })).status()).toBe(400);
    expect(
      (
        await worker(a, first.id, { action: 'enqueue', query: 'Missing location', permission: 'find_only' })
      ).status(),
    ).toBe(400);
    await a.getByRole('button', { name: 'Location & costs' }).click();
    const au = a.locator('#au-settings');
    await au.locator('[name=homeSearch]').fill('Darwin 0800');
    await au.locator('[name=home]').selectOption({ label: 'Darwin, NT 0800' });
    await expect(au.locator('[name=timezone]')).toHaveValue('Australia/Darwin');
    await au.locator('[name=radius]').fill('35');
    await au.locator('[name=pickup]').check();
    await au.locator('button[type=submit]').click();
    await expect(au.locator('[data-saved]')).toContainText('Saved');
    expect((await queue(b, second.id)).place).toBeNull();
    if (process.env.VECTOR_ROUTE_FIXTURE === 'yes') {
      const route = await post(
        a,
        'bridge',
        {
          method: 'australia',
          id: 'route',
          args: {
            action: 'estimate',
            destinationId: 'au:nt:0800:darwin%20city',
            resaleCents: 20000,
            purchaseCents: 9000,
            otherCents: 500,
            minProfitCents: 3000,
            minRoiBps: 3000,
            maxOfferCents: 12000,
            itemCount: 1,
            profile: { method: 'petrol', energyMilliUnitsPer100Km: 10000, energyCentsPerUnit: 200 },
          },
        },
        first.id,
      );
      const result = (await route.json()).value;
      expect(result.source).toBe('osrm');
      expect(result.outboundMetres).toBeGreaterThan(0);
      expect(result.returnMetres).toBeGreaterThan(0);
      expect(result.profitCents).toBeLessThan(10500);
    }
    await a.getByRole('button', { name: 'Close', exact: true }).click();
    if (process.env.VECTOR_SYNTHETIC_COMPANION === 'yes') {
      const project = process.env.VECTOR_PROJECT!;
      expect(project).toMatch(/^vt[0-9a-f]{10}$/);
      const api = project + '-' + first.id.replaceAll('-', '') + '-api-1';
      const fixture = spawn('docker', [
        'exec',
        '-i',
        api,
        'node',
        '-e',
        readFileSync('Tests/integration/search-fixture.cjs', 'utf8'),
      ]);
      let progress = '';
      fixture.stdout.on('data', (chunk) => {
        progress += chunk;
      });
      try {
        await expect.poll(() => progress).toContain('ready');
        await a.setViewportSize({ width: 390, height: 844 });
        await a.getByRole('button', { name: 'Discover', exact: true }).click();
        const dialog = a.locator('#vector-worker');
        await expect(dialog).toBeVisible();
        await dialog.locator('[name=query]').fill('Weekly fixture');
        await dialog.locator('[name=delay]').fill('90');
        await dialog.locator('[name=repeat]').selectOption('10080');
        await dialog.locator('[name=repeatConsent]').check();
        await dialog.locator('[name=consent]').check();
        await dialog.getByRole('button', { name: 'Save schedule' }).click();
        await dialog.getByRole('button', { name: 'Pause schedule' }).click({ timeout: 10000 });
        await expect(dialog.getByRole('button', { name: 'Resume schedule' })).toBeVisible();
        await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
        await expect(dialog.locator('.search-schedule')).toHaveCount(0);
        await dialog.locator('[name=repeat]').selectOption('0');
        await dialog.locator('[name=delay]').fill('0');
        await dialog.locator('[name=query]').fill('Synthetic desk');
        await dialog.locator('[name=consent]').check();
        await expect(dialog.locator('[name=review]')).not.toBeChecked();
        await dialog.locator('[name=review]').check();
        await a.screenshot({ path: 'build/worker-mobile.png' });
        expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
        await dialog.getByRole('button', { name: 'Queue search' }).click();
        await expect.poll(() => progress, { timeout: 12000 }).toContain('running');
        await a.goto('about:blank');
        await b.goto('about:blank');
        await admin.goto('about:blank');
        fixture.stdin.end('finish');
        await expect.poll(async () => (await queue(a, first.id)).jobs.at(-1)?.state).toBe('completed');
        await expect
          .poll(async () => (await queue(a, first.id)).jobs.at(-1)?.review?.reason)
          .toBe('connection_missing');
        expect((await queue(b, second.id)).jobs).toEqual([]);
        await a.setViewportSize({ width: 1280, height: 800 });
        await a.goto(base + '/');
        await a.getByRole('button', { name: 'Find listings', exact: true }).click();
        await expect(dialog).toContainText('Fixture desk result');
        await a.screenshot({ path: 'build/worker-desktop.png' });
        await a.setViewportSize({ width: 390, height: 844 });
        expect((await post(a, 'connections/ai', credential, first.id)).ok()).toBeTruthy();
        await a.route('**/api/v1/connections/ai', async (route) => {
          const args = route.request().postDataJSON();
          if (args.action !== 'prompt') return route.continue();
          expect(args.prompt).toContain('fixture condition');
          expect(args.photos[0]).toMatch(/^data:image\/jpeg;base64,/);
          await route.fulfill({ json: { text: 'Fixture resale range' } });
        });
        await dialog.getByRole('button', { name: 'Analyse deal' }).first().click({ timeout: 8000 });
        const details = a.locator('#listing-analysis');
        await details.locator('[name=description]').fill('fixture condition');
        await details.locator('[name=images]').setInputFiles('Web/platform/app-192.png');
        await details.locator('[name=billing]').selectOption('openai:personal', { timeout: 8000 });
        await details.getByRole('button', { name: 'Analyse with AI' }).click();
        await expect(details).toContainText('Fixture resale range');
        expect(await details.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
        await details.getByRole('button', { name: 'Calculate deal' }).click();
        await a.unroute('**/api/v1/connections/ai');
        await a.setViewportSize({ width: 1280, height: 800 });
        const deal = a.locator('#au-estimate');
        await expect(deal).toContainText('Fixture desk result');
        await deal.locator('[name=method]').selectOption('delivery');
        await deal.locator('[name=feeType]').selectOption('actual');
        for (const [key, value] of Object.entries({
          resale: 120,
          purchase: 60,
          other: 4,
          minProfit: 20,
          roi: 25,
          maxOffer: 90,
          fee: 18,
        }))
          await deal.locator('[name=' + key + ']').fill(String(value));
        await deal.getByRole('button', { name: 'Calculate deal' }).click();
        await expect(deal.locator('[data-result]')).toContainText('Profit A$38.00');
        await deal.locator('[data-acquired]').check();
        await deal.getByRole('button', { name: 'Save item and travel to inventory' }).click();
        await expect.poll(() => load(a, first.id)).toContain('Fixture desk result');
        await expect.poll(() => load(a, first.id)).toContain('"shareCents":1800');
        await a.getByRole('button', { name: 'Close', exact: true }).click();
        await b.goto(base + '/');
      } finally {
        fixture.stdin.end();
        if (fixture.exitCode === null) fixture.kill();
      }
    }
    // A ticket cannot be used from another session or replayed by its owner.
    const ticketPage = await a.request.get(base + '/desktop/');
    const socketPath = (await ticketPage.text()).match(/\/desktop\/ws\/[a-f0-9]{64}/)![0];
    const tryDesktop = (page: Page) =>
      page.evaluate(
        (path) =>
          new Promise<boolean>((resolve) => {
            const connection = new WebSocket(path);
            connection.onopen = () => {
              connection.close();
              resolve(true);
            };
            connection.onerror = () => resolve(false);
          }),
        pathForSocket(socketPath),
      );
    function pathForSocket(path: string) {
      return base!.replace(/^http/, 'ws') + path;
    }
    expect(await tryDesktop(b)).toBe(false);
    expect(await tryDesktop(a)).toBe(true);
    expect(await tryDesktop(a)).toBe(false);
    await a.goto(base + '/desktop/');
    await expect(a.locator('#status')).toHaveText('Connected to Chromium', { timeout: 15000 });
    await expect(a.locator('canvas').first()).toBeVisible();
    expect((await queue(a, first.id)).reason).toBe('manual');
    expect((await worker(a, first.id, { action: 'resume' })).status()).toBe(400);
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
    expect((await queue(a, first.id)).paused).toBe(true);
    if (process.env.VECTOR_SYNTHETIC_COMPANION === 'yes')
      expect((await queue(a, first.id)).jobs.at(-1).items[0].title).toBe('Fixture desk result');
    expect((await worker(a, first.id, { action: 'resume' })).ok()).toBeTruthy();
    await a.goto(base + '/desktop/');
    // After resume, the gateway allows 45s to drain worker activity before the 15s desktop handshake.
    await expect(a.locator('#status')).toHaveText('Connected to Chromium', { timeout: 45_000 + 15_000 });
    expect((await queue(a, first.id)).reason).toBe('manual');
    await expect(a.locator('canvas').first()).toBeVisible();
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
