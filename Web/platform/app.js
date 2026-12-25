(() => {
  'use strict';
  const app = document.getElementById('app'),
    session = document.getElementById('session');
  const escape = (value) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const logoutKey = 'vector-platform-logout';
  function announceLogout() {
    try {
      localStorage.setItem(logoutKey, String(Date.now()) + Math.random());
    } catch {}
  }
  window.addEventListener('storage', (event) => {
    if (event.key === logoutKey && event.newValue) {
      app.replaceChildren();
      location.replace('/account/');
    }
  });
  let user = null,
    poll = null,
    invitation = new URLSearchParams(location.hash.slice(1)).get('invite');
  async function api(path, options = {}) {
    const headers = { ...options.headers };
    if (options.body != null) headers['Content-Type'] = 'application/json';
    const response = await fetch('/api/v1' + path, { credentials: 'same-origin', ...options, headers });
    let body;
    try {
      body = await response.json();
    } catch {
      body = {};
    }
    if (!response.ok) {
      const error = new Error(body.error || 'The request could not be completed.');
      error.status = response.status;
      throw error;
    }
    return body;
  }
  const post = (path, body = {}) => api(path, { method: 'POST', body: JSON.stringify(body) });
  function setError(error) {
    const el = document.getElementById('error');
    const message = error?.message || String(error);
    if (el && el.textContent !== message) el.textContent = message;
  }
  function showSession() {
    session.innerHTML = user
      ? '<div class="session"><span>' +
        escape(user.email) +
        '</span><a href="/account/integrations.html" class="inherit-link">Connections</a><button id="logout" class="quiet">Sign out</button></div>'
      : '';
    if (user)
      document.getElementById('logout').onclick = async () => {
        try {
          await post('/auth/logout');
          user = null;
          clearInterval(poll);
          announceLogout();
          location.replace('/account/');
        } catch (error) {
          setError(error);
        }
      };
  }
  function auth() {
    clearInterval(poll);
    showSession();
    const accepting = !!invitation;
    app.innerHTML =
      '<section class="auth"><span class="eyebrow">' +
      (accepting ? 'You’re invited' : 'Welcome back') +
      '</span><h1>' +
      (accepting ? 'Create your account' : 'Sign in to your workspace') +
      '</h1><p>' +
      (accepting
        ? 'Choose a password with at least 12 characters to accept your invitation and open your workspace.'
        : 'Access your inventory and your dedicated Marketplace browser.') +
      '</p><form class="panel" id="auth-form">' +
      (accepting
        ? ''
        : '<label class="field">Email<input name="email" type="email" autocomplete="username" required></label>') +
      '<label class="field">Password<input name="password" type="password" autocomplete="' +
      (accepting ? 'new-password' : 'current-password') +
      '" ' +
      (accepting ? 'minlength="12" ' : '') +
      'required></label><p class="error" id="error" role="alert"></p><button class="primary" type="submit">' +
      (accepting ? 'Accept invitation' : 'Sign in') +
      '</button></form></section>';
    document.getElementById('auth-form').onsubmit = async (event) => {
      event.preventDefault();
      const form = event.currentTarget,
        button = form.querySelector('button'),
        fields = new FormData(form);
      button.disabled = true;
      setError('');
      try {
        const result = accepting
          ? await post('/auth/accept', { token: invitation, password: fields.get('password') })
          : await post('/auth/login', { email: fields.get('email'), password: fields.get('password') });
        announceLogout();
        user = result.user;
        if (accepting) {
          invitation = null;
          history.replaceState(null, '', location.pathname);
        }
        showSession();
        await route();
      } catch (error) {
        setError(error);
      } finally {
        button.disabled = false;
      }
    };
  }
  async function route() {
    showSession();
    if (user.role === 'admin') await admin();
    else await workspace();
  }
  async function workspace() {
    clearInterval(poll);
    app.innerHTML =
      '<section class="workspace"><span class="eyebrow">Your workspace</span><h1>Getting things ready</h1><p class="sub">Your inventory and dedicated browser are kept in your workspace.</p><div class="panel"><div class="orb" aria-hidden="true"></div><div><h2 aria-live="polite" id="workspace-title">Checking status…</h2><p class="sub" id="workspace-detail">This may take a moment.</p><p class="error" id="error" role="alert"></p><button id="retry" hidden>Retry workspace</button></div></div></section>';
    const retry = document.getElementById('retry');
    const heading = app.querySelector('h1');
    const orb = app.querySelector('.orb');
    let previousState;
    retry.onclick = async () => {
      retry.disabled = true;
      setError('');
      try {
        await post('/workspace/retry');
        await refresh();
      } catch (error) {
        setError(error);
      } finally {
        retry.disabled = false;
      }
    };
    let busy = false,
      finished = false;
    async function refresh() {
      if (busy) return;
      busy = true;
      try {
        const { state } = await api('/workspace');
        setError('');
        if (previousState === state) return;
        previousState = state;
        orb.hidden = state !== 'starting';
        heading.textContent = state === 'starting' ? 'Getting things ready' : 'Workspace status';
        if (state === 'running') {
          finished = true;
          clearInterval(poll);
          if (!new URLSearchParams(location.search).has('manage')) {
            location.replace('/');
            return;
          }
          heading.textContent = 'Account';
          document.getElementById('workspace-title').textContent = 'Workspace running';
          document.getElementById('workspace-detail').innerHTML =
            '<a href="/" class="inherit-link">Return to inventory</a>';
          retry.hidden = true;
          return;
        }
        const messages = {
          starting: [
            'Starting your workspace',
            'Your dedicated workspace is starting. This page will update automatically.',
          ],
          stopped: [
            'Workspace stopped',
            'Your workspace was stopped by an administrator. Contact your administrator to start it.',
          ],
          failed: [
            'Workspace needs attention',
            'The workspace could not start. Retry now or contact your administrator if this continues.',
          ],
          absent: [
            'Workspace not ready',
            'Your workspace has not been provisioned yet. Contact your administrator.',
          ],
        };
        const [title, detail] = messages[state] || ['Checking workspace', 'Waiting for a workspace status.'];
        document.getElementById('workspace-title').textContent = title;
        document.getElementById('workspace-detail').textContent = detail;
        retry.hidden = state !== 'failed';
        setError('');
      } catch (error) {
        if (error.status === 401) {
          finished = true;
          user = null;
          auth();
          return;
        }
        setError(error);
      } finally {
        busy = false;
      }
    }
    await refresh();
    if (!finished) poll = setInterval(refresh, 3000);
  }
  async function admin() {
    clearInterval(poll);
    app.innerHTML =
      '<section><div class="intro"><div><span class="eyebrow">Administration</span><h1>Manage workspaces</h1><p>Invite people and monitor their workspace status.</p></div><a class="invite-jump" href="#invite-email">Invite someone</a></div><p class="error" id="error" role="alert"></p><div class="grid"><section class="panel"><h2>People & workspaces</h2><p class="sub">Stop keeps the account active. Suspend signs the member out and stops their workspace. Archive permanently disables access.</p><div class="list" id="users">Loading…</div></section><div><section class="panel"><h2>Invite someone</h2><p class="sub">Create a private link for one person. Share it with them directly.</p><form id="invite-form"><label class="field">Email<input id="invite-email" name="email" type="email" autocomplete="email" required></label><button class="primary" type="submit">Create invitation</button></form><div id="invite-result"></div></section><section class="panel invitations"><h2>Invitations</h2><p class="sub">Review or revoke pending invitations.</p><div class="list" id="invitations">Loading…</div></section></div></div></section>';
    const form = document.getElementById('invite-form');
    app.querySelector('h1').tabIndex = -1;
    app.querySelector('h1').focus();
    let displayedInvitation = null;
    const clearInvite = (id) => {
      if (displayedInvitation?.id === id) {
        displayedInvitation = null;
        document.getElementById('invite-result').replaceChildren();
      }
    };
    const validInvite = (i) =>
      !i.acceptedAt &&
      !i.revokedAt &&
      Number.isFinite(Date.parse(i.expiresAt)) &&
      Date.parse(i.expiresAt) > Date.now();
    const actionsFor = (person) => {
      if (person.status === 'archived') return [];
      if (person.status === 'suspended') return ['resume', 'archive'];
      if (person.status !== 'active') return [];
      const workspace =
        person.state === 'failed'
          ? ['retry', 'stop']
          : person.state === 'stopped' || person.state === 'absent'
            ? ['start']
            : person.state === 'running' || person.state === 'starting'
              ? ['stop']
              : [];
      return [...workspace, 'suspend', 'archive'];
    };
    form.onsubmit = async (event) => {
      event.preventDefault();
      const button = form.querySelector('button');
      button.disabled = true;
      setError('');
      try {
        const result = await post('/admin/invitations', { email: new FormData(form).get('email') });
        const link = location.origin + '/account/#invite=' + encodeURIComponent(result.token);
        displayedInvitation = { id: result.id, expiresAt: result.expiresAt };
        const expiry = Date.parse(result.expiresAt);
        if (Number.isFinite(expiry)) {
          const id = result.id;
          setTimeout(() => clearInvite(id), Math.max(0, Math.min(2147483647, expiry - Date.now())));
        }
        const output = document.getElementById('invite-result');
        output.innerHTML =
          '<div class="invite-result"><strong>Invitation link</strong><p class="sub">Copy this link now and share it privately.</p><input readonly aria-label="Invitation link"><button id="copy-invite" type="button">Copy link</button><p class="success" id="copy-status" role="status"></p></div>';
        output.querySelector('input').value = link;
        document.getElementById('copy-invite').focus();
        document.getElementById('copy-invite').onclick = async () => {
          try {
            await navigator.clipboard.writeText(link);
            document.getElementById('copy-status').textContent = 'Link copied.';
          } catch {
            output.querySelector('input').select();
            document.getElementById('copy-status').textContent = 'Select and copy the link above.';
          }
        };
        form.reset();
        await refresh();
      } catch (error) {
        setError(error);
      } finally {
        button.disabled = false;
      }
    };
    let refreshing = false,
      lastSnapshot;
    async function refresh() {
      if (refreshing) return;
      refreshing = true;
      try {
        const [people, invites] = await Promise.all([api('/admin/users'), api('/admin/invitations')]);
        const users = document.getElementById('users'),
          list = document.getElementById('invitations');
        const snapshot = JSON.stringify([
          people.users,
          invites.invitations,
          invites.invitations.map(validInvite),
        ]);
        if (displayedInvitation) {
          const current = invites.invitations.find((i) => i.id === displayedInvitation.id);
          if ((current && !validInvite(current)) || !validInvite(displayedInvitation))
            clearInvite(displayedInvitation.id);
        }
        if (snapshot === lastSnapshot) return;
        lastSnapshot = snapshot;
        // Keep keyboard focus on the same account, even if polling reorders the rows.
        const previousFocus = document.activeElement;
        const focusKey = previousFocus?.dataset.focusKey;
        const rowKey = previousFocus?.closest('.row')?.dataset.rowKey;
        users.innerHTML = people.users.length
          ? people.users
              .map(
                (p, index) =>
                  '<div class="row" tabindex="-1" role="group" data-row-key="p-' +
                  escape(p.id) +
                  '" aria-label="' +
                  escape(p.email) +
                  '"><div><strong>' +
                  escape(p.email) +
                  '</strong><div class="meta">Account: ' +
                  escape(p.status) +
                  ' · Workspace: <span class="pill">' +
                  escape(p.state) +
                  '</span></div></div><div class="actions">' +
                  actionsFor(p)
                    .map(
                      (action) =>
                        '<button type="button" ' +
                        (action === 'archive' ? 'class="danger" ' : '') +
                        'data-focus-key="' +
                        escape(p.id) +
                        '-' +
                        action +
                        '" data-user="' +
                        index +
                        '" data-action="' +
                        action +
                        '">' +
                        action[0].toUpperCase() +
                        action.slice(1) +
                        '</button>',
                    )
                    .join('') +
                  '</div></div>',
              )
              .join('')
          : '<p class="sub">No users yet.</p>';
        users.querySelectorAll('[data-user]').forEach(
          (button) =>
            (button.onclick = async () => {
              const person = people.users[Number(button.dataset.user)],
                action = button.dataset.action;
              if (
                action === 'archive' &&
                !confirm(
                  'Permanently disable ' +
                    person.email +
                    '? Their stored data will remain on the host. This cannot be undone here.',
                )
              )
                return;
              button.disabled = true;
              setError('');
              try {
                await post('/admin/users/' + encodeURIComponent(person.id) + '/' + action);
                await refresh();
              } catch (error) {
                setError(error);
              } finally {
                button.disabled = false;
              }
            }),
        );
        list.innerHTML = invites.invitations.length
          ? invites.invitations
              .map(
                (i, index) =>
                  '<div class="row" tabindex="-1" role="group" data-row-key="i-' +
                  escape(i.id) +
                  '" aria-label="' +
                  escape(i.email) +
                  '"><div><strong>' +
                  escape(i.email) +
                  '</strong><div class="meta">' +
                  (i.acceptedAt
                    ? 'Accepted'
                    : i.revokedAt
                      ? 'Revoked'
                      : !validInvite(i)
                        ? 'Expired'
                        : 'Expires ' + escape(new Date(i.expiresAt).toLocaleString())) +
                  '</div></div>' +
                  (validInvite(i)
                    ? '<button type="button" data-focus-key="invite-' +
                      escape(i.id) +
                      '" data-revoke="' +
                      index +
                      '">Revoke</button>'
                    : '') +
                  '</div>',
              )
              .join('')
          : '<p class="sub">No invitations yet.</p>';
        if (focusKey || rowKey) {
          const replacement =
            [...app.querySelectorAll('[data-focus-key]')].find((el) => el.dataset.focusKey === focusKey) ||
            [...app.querySelectorAll('[data-row-key]')].find((el) => el.dataset.rowKey === rowKey);
          (replacement || app.querySelector('h1')).focus({ preventScroll: true });
        }
        list.querySelectorAll('[data-revoke]').forEach(
          (button) =>
            (button.onclick = async () => {
              button.disabled = true;
              setError('');
              try {
                await api(
                  '/admin/invitations/' +
                    encodeURIComponent(invites.invitations[Number(button.dataset.revoke)].id),
                  { method: 'DELETE' },
                );
                await refresh();
              } catch (error) {
                setError(error);
              } finally {
                button.disabled = false;
              }
            }),
        );
      } catch (error) {
        if (error.status === 401) {
          user = null;
          auth();
          return;
        }
        setError(error);
      } finally {
        refreshing = false;
      }
    }
    await refresh();
    if (user?.role === 'admin') poll = setInterval(refresh, 5000);
  }
  async function init() {
    if (invitation) {
      auth();
      return;
    }
    try {
      ({ user } = await api('/auth/me'));
      await route();
    } catch (error) {
      if (error.status === 401) auth();
      else {
        app.innerHTML =
          '<section class="auth"><h1>Unable to connect</h1><p class="error" id="error" role="alert"></p><button id="retry-connection">Try again</button></section>';
        document.getElementById('retry-connection').onclick = () => location.reload();
        setError(error);
      }
    }
  }
  init();
})();
