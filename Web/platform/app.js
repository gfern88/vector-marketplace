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
  const localDate = new Intl.DateTimeFormat('en-AU', {
    day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
  const skeleton = (message) =>
    '<div class="account-list-loading"><p role="status">' + message +
    '</p><div class="account-skeleton" aria-hidden="true"><span></span><span></span></div></div>';
  const empty = (heading, detail) =>
    '<div class="account-empty"><strong>' + heading + '</strong><p>' + detail + '</p></div>';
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
    invitation = new URLSearchParams(location.hash.slice(1)).get('invite'),
    maskedDestination = '';
  if (invitation) history.replaceState(null, '', location.pathname + location.search);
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
    const admin = user?.role === 'admin';
    session.innerHTML = user
      ? `<nav class="rail" aria-label="Workspace">
          ${admin ? '' : '<a href="/" data-icon="today">Today</a>'}
          <a href="/account/?manage" aria-current="page" data-icon="${admin ? 'people' : 'account'}">${admin ? 'Workspaces' : 'Account'}</a>
          <a href="/account/integrations.html" data-icon="connect" class="inherit-link">Connections</a>
        </nav>
        <div class="session"><span>${escape(user.email)}</span>
          <button id="logout" data-icon="logout" class="quiet">Sign out</button>
        </div>`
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
        ? 'Invitation for <strong id="invite-destination"></strong>. Choose a password with at least 12 characters.'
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
    if (accepting) document.getElementById('invite-destination').textContent = maskedDestination;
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
      '<section class="workspace"><h1>Getting things ready</h1><p class="sub">Your inventory and dedicated browser are kept in your workspace.</p><div class="panel account-workspace-status" data-state="starting"><div class="orb" aria-hidden="true"></div><div><h2 aria-live="polite" id="workspace-title">Checking status…</h2><p class="sub" id="workspace-detail">This may take a moment.</p><p class="error" id="error" role="alert"></p><button id="retry" hidden>Retry workspace</button></div></div></section>';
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
        orb.parentElement.dataset.state = state;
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
            '<a href="/" class="button primary">Go to Today</a>';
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
      '<section class="account-admin"><div class="intro"><div><h1>Manage workspaces</h1><p>Invite people and monitor their workspace status.</p></div><a class="invite-jump" href="#invite-email">Invite someone</a></div><p class="error" id="error" role="alert"></p><div class="grid"><section class="panel"><h2>People & workspaces</h2><p class="sub">Manage workspace runtime separately from access to the account.</p><p class="sub" id="admin-outcome" role="status"></p><div class="list" id="users">' + skeleton('Loading accounts…') + '</div></section><div><section class="panel"><h2>Invite someone</h2><p class="sub">Create a private link for one person. Share it with them directly.</p><form id="invite-form"><label class="field">Email<input id="invite-email" name="email" type="email" autocomplete="email" required></label><button class="primary" type="submit">Create invitation</button></form><div id="invite-result"></div></section><section class="panel invitations"><h2>Invitations</h2><p class="sub">Review or revoke pending invitations.</p><div class="list" id="invitations">' + skeleton('Loading invitations…') + '</div></section></div></div></section>';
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
      if (person.status === 'archived') return { runtime: [], access: [] };
      if (person.status === 'suspended') return { runtime: [], access: ['resume', 'archive'] };
      if (person.status !== 'active') return { runtime: [], access: [] };
      const workspace =
        person.state === 'failed'
          ? ['retry', 'stop']
          : person.state === 'stopped' || person.state === 'absent'
            ? ['start']
            : person.state === 'running' || person.state === 'starting'
              ? ['stop']
              : [];
      return { runtime: workspace, access: ['suspend', 'archive'] };
    };
    const outcomes = {
      start: 'Workspace start requested. The account remains active.',
      retry: 'Workspace retry requested. The account remains active.',
      stop: 'Workspace stop requested. The member can still sign in to their account.',
      suspend: 'Account suspended. Sessions were revoked and the workspace is stopping. Stored data remains on the host.',
      resume: 'Account access restored. The member can sign in again and the workspace is starting.',
      archive: 'Account archived. Access is permanently disabled and sessions were revoked. Stored data remains on the host.',
    };
    const accessStatus = (person) => ({
      suspended: 'Sign-in is blocked until access is resumed. Stored data remains on the host.',
      archived: 'Sign-in is permanently disabled. Stored data remains on the host.',
    }[person.status] || '');
    const renderGroup = (name, actions, person, index) => {
      if (!actions.length) return '';
      return '<div class="admin-action-group" role="group" aria-label="' + name + '"><span>' + name +
        '</span><div class="actions">' + actions.map(action =>
          '<button type="button" ' + (action === 'archive' ? 'class="danger" ' : '') +
          'data-focus-key="' + escape(person.id) + '-' + action + '" data-user="' + index + '" data-action="' +
          action + '">' + action[0].toUpperCase() + action.slice(1) + '</button>',
        ).join('') + '</div></div>';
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
              .map((p, index) => {
                const { runtime, access } = actionsFor(p);
                const detail = accessStatus(p);
                return '<div class="row admin-user-row" tabindex="-1" role="group" data-row-key="p-' +
                  escape(p.id) + '" aria-label="' + escape(p.email) + '"><div><strong>' + escape(p.email) +
                  '</strong><div class="meta">Account: ' + escape(p.status) +
                  ' · Workspace: <span class="pill">' + escape(p.state) + '</span></div>' +
                  (detail ? '<p class="sub admin-account-detail">' + escape(detail) + '</p>' : '') +
                  '</div><div class="admin-person-actions">' +
                  renderGroup('Workspace controls', runtime, p, index) +
                  renderGroup('Account access', access, p, index) + '</div></div>';
              })
              .join('')
          : empty('No members yet', 'Create an invitation to give someone access to their own workspace.');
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
              const outcome = document.getElementById('admin-outcome');
              const group = button.closest('.admin-user-row');
              const controls = [...group.querySelectorAll('button')];
              controls.forEach((control) => { control.disabled = true; });
              outcome.textContent = '';
              setError('');
              try {
                await post('/admin/users/' + encodeURIComponent(person.id) + '/' + action);
                outcome.textContent = person.email + ' · ' + outcomes[action];
                await refresh();
              } catch (error) {
                setError(error);
              } finally {
                controls.forEach((control) => { control.disabled = false; });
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
                        : 'Expires ' + escape(localDate.format(new Date(i.expiresAt)))) +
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
          : empty('No invitations yet', 'New invitations will appear here with their expiry and status.');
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
        for (const id of ['users', 'invitations']) {
          const target = document.getElementById(id);
          if (target?.querySelector('.account-list-loading')) {
            target.innerHTML = empty('Could not load this list', 'We’ll retry automatically.');
          }
        }
      } finally {
        refreshing = false;
      }
    }
    await refresh();
    if (user?.role === 'admin') poll = setInterval(refresh, 5000);
  }
  async function verifyInvitation() {
    app.innerHTML = '<section class="auth"><h1>Checking your invitation</h1><div class="panel">' +
      skeleton('Verifying the invitation link…') + '</div></section>';
    try {
      const result = await post('/auth/invitation', { token: invitation });
      if (typeof result.maskedEmail !== 'string' || !result.maskedEmail) throw Error('Invalid invitation response.');
      maskedDestination = result.maskedEmail;
      auth();
    } catch (error) {
      app.innerHTML =
        '<section class="auth"><h1>Unable to open invitation</h1><p class="error" id="error" role="alert"></p><div class="actions"><a class="invite-jump" href="/account/">Back to sign in</a>' +
        (error.status === 404 ? '' : '<button type="button" id="retry-invite">Try again</button>') +
        '</div></section>';
      setError(error);
      const retry = document.getElementById('retry-invite');
      if (retry) retry.onclick = verifyInvitation;
    }
  }

  async function init() {
    if (invitation) {
      await verifyInvitation();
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
