import { test, expect } from '@playwright/test';

const url = process.env.VECTOR_PLATFORM_URL;
const email = process.env.VECTOR_ADMIN_EMAIL;
const password = process.env.VECTOR_ADMIN_PASSWORD;
test.skip(
  !url || !email || !password,
  'Set VECTOR_PLATFORM_URL, VECTOR_ADMIN_EMAIL and VECTOR_ADMIN_PASSWORD to run platform smoke tests.',
);

test('admin signs in, creates and revokes an invitation, then signs out', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(new URL('/account/', url!).href);
  await page.getByLabel('Email').fill(email!);
  await page.getByLabel('Password').fill(password!);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Manage workspaces' })).toBeVisible();
  const invitee = `platform-smoke-${Date.now()}@example.invalid`;
  await page.getByLabel('Email').fill(invitee);
  await page.getByRole('button', { name: 'Create invitation' }).click();
  await expect(page.getByLabel('Invitation link')).toHaveValue(/\/account\/#invite=.+/);
  const row = page.locator('.row').filter({ hasText: invitee });
  await expect(row).toBeVisible();
  const revoked = page.waitForRequest(
    (request) => request.method() === 'DELETE' && request.url().includes('/api/v1/admin/invitations/'),
  );
  await row.getByRole('button', { name: 'Revoke' }).click();
  expect((await revoked).headers()['content-type']).toBeUndefined();
  await expect(page.getByLabel('Invitation link')).toHaveCount(0);
  await expect(row).toContainText('Revoked');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('invitation verification reveals only the masked destination before acceptance', async ({ page }) => {
  const token = 'A'.repeat(43);
  let verify = 0;
  await page.route('**/api/v1/auth/invitation', async route => {
    verify++;
    expect(route.request().postDataJSON()).toEqual({ token });
    await route.fulfill({ json: { maskedEmail: 'm•••@e•••' } });
  });
  await page.goto(new URL('/account/#invite=' + token, url!).href);
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await expect(page.locator('#invite-destination')).toHaveText('m•••@e•••');
  await expect(page.getByLabel('Email')).toHaveCount(0);
  await expect(page).toHaveURL(new URL('/account/', url!).href);
  expect(verify).toBe(1);
});

test('account view fits a mobile screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(new URL('/account/', url!).href);
  await expect(page.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});

test('member sees failure and can retry provisioning', async ({ page }) => {
  let state = 'failed';
  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill({
      json: { user: { id: 'u', email: 'member@example.invalid', role: 'user', status: 'active' } },
    }),
  );
  await page.route('**/api/v1/workspace', (route) => route.fulfill({ json: { state } }));
  await page.route('**/api/v1/workspace/retry', (route) => {
    state = 'starting';
    return route.fulfill({ json: { state } });
  });
  await page.goto(new URL('/account/', url!).href);
  await expect(page.getByRole('heading', { name: 'Workspace needs attention' })).toBeVisible();
  await page.getByRole('button', { name: 'Retry workspace' }).click();
  await expect(page.getByRole('heading', { name: 'Starting your workspace' })).toBeVisible();
});

test('dashboard bridge carries workspace identity on every request', async ({ page }) => {
  await page.goto(new URL('/account/', url!).href);
  let header = '';
  await page.route('**/api/v1/bridge', (route) => {
    header = route.request().headers()['x-vector-workspace'] || '';
    return route.fulfill({
      json: { id: '1', ok: true, value: { state: '', dataPath: '/data' }, revision: 0 },
    });
  });
  await page.evaluate(() => {
    (window as any).VECTOR_PLATFORM = true;
    (window as any).VECTOR_WORKSPACE_ID = 'synthetic-workspace';
  });
  await page.addScriptTag({ url: '/linux.js' });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        (window as any).vectorReceive = () => resolve();
        (window as any).webkit.messageHandlers.vector.postMessage({ id: '1', method: 'load', args: {} });
      }),
  );
  expect(header).toBe('synthetic-workspace');
});

test('administrator-stopped workspaces cannot be retried by a member', async ({ page }) => {
  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill({
      json: { user: { id: 'u', email: 'member@example.invalid', role: 'user', status: 'active' } },
    }),
  );
  await page.route('**/api/v1/workspace', (route) => route.fulfill({ json: { state: 'stopped' } }));
  await page.goto(new URL('/account/', url!).href);
  await expect(page.getByRole('heading', { name: 'Workspace stopped' })).toBeVisible();
  await expect(page.getByText('Contact your administrator to start it.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry workspace' })).toBeHidden();
});

test('admin status updates preserve invitation entry', async ({ page }) => {
  let state = 'starting';
  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill({
      json: { user: { id: 'a', email: 'admin@example.invalid', role: 'admin', status: 'active' } },
    }),
  );
  await page.route('**/api/v1/admin/users', (route) =>
    route.fulfill({
      json: { users: [{ id: 'u', email: 'member@example.invalid', status: 'active', state }] },
    }),
  );
  await page.route('**/api/v1/admin/invitations', (route) => route.fulfill({ json: { invitations: [] } }));
  await page.goto(new URL('/account/', url!).href);
  await expect(page.getByText('starting', { exact: true })).toBeVisible();
  await page.getByLabel('Email').fill('draft@example.invalid');
  state = 'running';
  await expect(page.getByText('running', { exact: true })).toBeVisible({ timeout: 8000 });
  await expect(page.getByLabel('Email')).toHaveValue('draft@example.invalid');
});

test('a sign-out event clears another dashboard tab', async ({ context, page }) => {
  const dashboard = new URL('/dashboard-test', url!).href;
  await page.route(dashboard, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<html><body><div id="sensitive">Private inventory</div></body></html>',
    }),
  );
  await page.goto(dashboard);
  await page.evaluate(() => {
    (window as any).VECTOR_PLATFORM = true;
  });
  await page.addScriptTag({ url: '/linux.js' });
  const other = await context.newPage();
  await other.route('**/api/v1/auth/me', (route) =>
    route.fulfill({
      json: { user: { id: 'a', email: 'admin@example.invalid', role: 'admin', status: 'active' } },
    }),
  );
  await other.route('**/api/v1/auth/logout', (route) => route.fulfill({ json: { ok: true } }));
  await other.route('**/api/v1/admin/users', (route) => route.fulfill({ json: { users: [] } }));
  await other.route('**/api/v1/admin/invitations', (route) => route.fulfill({ json: { invitations: [] } }));
  await other.goto(new URL('/account/', url!).href);
  await other.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/account\//);
  await expect(page.locator('#sensitive')).toHaveCount(0);
  await other.close();
});

test('admin sees only relevant controls for each account and workspace state', async ({ page }) => {
  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill({
      json: { user: { id: 'a', email: 'admin@example.invalid', role: 'admin', status: 'active' } },
    }),
  );
  await page.route('**/api/v1/admin/users', (route) =>
    route.fulfill({
      json: {
        users: [
          { id: '1', email: 'running@example.invalid', status: 'active', state: 'running' },
          { id: '2', email: 'stopped@example.invalid', status: 'active', state: 'stopped' },
          { id: '3', email: 'failed@example.invalid', status: 'active', state: 'failed' },
          { id: '4', email: 'suspended@example.invalid', status: 'suspended', state: 'stopped' },
          { id: '5', email: 'archived@example.invalid', status: 'archived', state: 'stopped' },
        ],
      },
    }),
  );
  await page.route('**/api/v1/admin/invitations', (route) => route.fulfill({ json: { invitations: [] } }));
  await page.goto(new URL('/account/', url!).href);
  for (const [name, expected] of [
    ['running', ['Stop', 'Suspend', 'Archive']],
    ['stopped', ['Start', 'Suspend', 'Archive']],
    ['failed', ['Retry', 'Stop', 'Suspend', 'Archive']],
    ['suspended', ['Resume', 'Archive']],
    ['archived', []],
  ] as const) {
    const row = page.locator('.row').filter({ hasText: `${name}@example.invalid` });
    await expect(row).toBeVisible();
    expect(await row.getByRole('button').allTextContents()).toEqual(expected);
    if (name === 'running') {
      await expect(row.getByRole('group', { name: 'Workspace controls' }).getByRole('button')).toHaveText('Stop');
      await expect(row.getByRole('group', { name: 'Account access' }).getByRole('button')).toHaveText(['Suspend', 'Archive']);
    }
    if (name === 'suspended') await expect(row).toContainText('Sign-in is blocked until access is resumed');
    if (name === 'archived') await expect(row).toContainText('Stored data remains on the host');
  }
});

test('expired invitations remove the copyable link', async ({ page }) => {
  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill({
      json: { user: { id: 'a', email: 'admin@example.invalid', role: 'admin', status: 'active' } },
    }),
  );
  await page.route('**/api/v1/admin/users', (route) => route.fulfill({ json: { users: [] } }));
  let invite: any = null;
  await page.route('**/api/v1/admin/invitations', (route) => {
    if (route.request().method() === 'POST') {
      invite = {
        id: 'i',
        email: 'new@example.invalid',
        expiresAt: new Date(Date.now() + 1000).toISOString(),
        token: 'token',
      };
      return route.fulfill({ json: invite });
    }
    return route.fulfill({ json: { invitations: invite ? [invite] : [] } });
  });
  await page.goto(new URL('/account/', url!).href);
  await page.getByLabel('Email').fill('new@example.invalid');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  await expect(page.getByLabel('Invitation link')).toBeVisible();
  await expect(page.getByLabel('Invitation link')).toHaveCount(0, { timeout: 4000 });
});

test('accepted invitation removes the previously displayed link on refresh', async ({ page }) => {
  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill({
      json: { user: { id: 'a', email: 'admin@example.invalid', role: 'admin', status: 'active' } },
    }),
  );
  await page.route('**/api/v1/admin/users', (route) => route.fulfill({ json: { users: [] } }));
  let invite: any = null;
  await page.route('**/api/v1/admin/invitations', (route) => {
    if (route.request().method() === 'POST') {
      invite = {
        id: 'i',
        email: 'new@example.invalid',
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        token: 'token',
      };
      return route.fulfill({ json: invite });
    }
    return route.fulfill({ json: { invitations: invite ? [invite] : [] } });
  });
  await page.goto(new URL('/account/', url!).href);
  await page.getByLabel('Email').fill('new@example.invalid');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  await expect(page.getByLabel('Invitation link')).toBeVisible();
  invite.acceptedAt = new Date().toISOString();
  await expect(page.getByLabel('Invitation link')).toHaveCount(0, { timeout: 8000 });
});

test('mobile administration keeps the same member focused after a list reorder', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill({
      json: { user: { id: 'a', email: 'admin@example.invalid', role: 'admin', status: 'active' } },
    }),
  );
  const members = ['first', 'second'].map((id) => ({
    id,
    email: id + '-long-name-for-a-narrow-screen@example.invalid',
    status: 'active',
    state: 'running',
  }));
  await page.route('**/api/v1/admin/users', (route) => route.fulfill({ json: { users: members } }));
  await page.route('**/api/v1/admin/invitations', (route) => route.fulfill({ json: { invitations: [] } }));
  await page.goto(new URL('/account/', url!).href);
  const jump = page.getByRole('link', { name: 'Invite someone' });
  await expect(jump).toBeInViewport();
  await jump.press('Enter');
  await expect(page.getByLabel('Email')).toBeFocused();
  const first = page.getByRole('group', { name: members[0].email });
  const suspend = first.getByRole('button', { name: 'Suspend' });
  await suspend.focus();
  members.reverse();
  await expect(page.locator('#users .row').first()).toContainText(members[0].email, { timeout: 8000 });
  await expect(suspend).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('admin suspension revokes access without suggesting data deletion', async ({ page }) => {
  const member = { id: 'member', email: 'member@example.invalid', status: 'active', state: 'running' };
  await page.route('**/api/v1/auth/me', route =>
    route.fulfill({ json: { user: { id: 'a', email: 'admin@example.invalid', role: 'admin' } } }));
  await page.route('**/api/v1/admin/users', route => route.fulfill({ json: { users: [member] } }));
  await page.route('**/api/v1/admin/invitations', route => route.fulfill({ json: { invitations: [] } }));
  await page.route('**/api/v1/admin/users/member/suspend', route => {
    member.status = 'suspended';
    member.state = 'stopped';
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(new URL('/account/', url!).href);
  const account = page.getByRole('group', { name: member.email });
  await account.getByRole('group', { name: 'Account access' }).getByRole('button', { name: 'Suspend' }).click();
  await expect(page.locator('#admin-outcome')).toContainText('Sessions were revoked');
  await expect(account).toContainText('Stored data remains on the host');
  await expect(account.getByRole('group', { name: 'Workspace controls' })).toHaveCount(0);
});
