// Browser-hosted Linux preview. Only authenticated workspaces expose the find-only queue.
(() => {
  'use strict';
  window.VECTOR_LINUX_PREVIEW = true;
  const logoutKey = 'vector-platform-logout';
  if (window.VECTOR_PLATFORM) {
    // Clear stale inventory after remote suspension, session expiry or an account switch.
    async function verifyWorkspace() {
      try {
        const response = await fetch('/api/v1/workspace', { cache: 'no-store' });
        const workspace = response.ok ? await response.json() : null;
        if (
          [401, 403].includes(response.status) ||
          (workspace && (workspace.id !== window.VECTOR_WORKSPACE_ID || workspace.state !== 'running'))
        ) {
          document.body.replaceChildren();
          location.replace('/account/');
        }
      } catch {
        /* Retry on the next interval if the host is briefly unavailable. */
      }
    }
    setInterval(verifyWorkspace, 10000);
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) void verifyWorkspace();
    });
    window.addEventListener('storage', (event) => {
      if (event.key === logoutKey && event.newValue) {
        document.body.replaceChildren();
        window.location.replace('/account/');
      }
    });
  }
  let revision = null,
    conflict = false,
    saveChain = Promise.resolve();
  const allowed = new Set(['load', 'save', 'backup', 'export', 'runtimeStatus', 'chromeStatus', 'australia']);
  const deliver = (response) => window.vectorReceive(response);
  async function request(message) {
    if (!(window.VECTOR_PLATFORM && message.method === 'worker') && !allowed.has(message.method))
      throw Error('This action is unavailable in the Linux preview.');
    if (message.method === 'save' && (conflict || !Number.isInteger(revision)))
      throw Error('The workspace changed elsewhere. Reload this page before saving.');
    const body = { id: message.id, method: message.method, args: message.args || {} };
    if (message.method === 'save') body.revision = revision;
    const headers = { 'Content-Type': 'application/json' };
    if (window.VECTOR_PLATFORM) {
      if (typeof window.VECTOR_WORKSPACE_ID !== 'string' || !window.VECTOR_WORKSPACE_ID)
        throw Error('Workspace identity is unavailable. Reload this page.');
      headers['X-Vector-Workspace'] = window.VECTOR_WORKSPACE_ID;
    }
    const response = await fetch('/api/v1/bridge', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (window.VECTOR_PLATFORM && (response.status === 401 || response.status === 403)) {
      window.location.replace('/account/');
      throw Error('Your session or workspace has changed. Sign in again.');
    }
    const result = await response.json();
    if (response.status === 409 && message.method === 'save') conflict = true;
    if (!response.ok || !result.ok) throw Error(result.error || 'Local service request failed.');
    if ((message.method === 'load' || message.method === 'save') && !Number.isInteger(result.revision))
      throw Error('Local service did not return a workspace revision.');
    if (message.method === 'load' || message.method === 'save') revision = result.revision;
    if (message.method === 'load') {
      window.vectorZone = result.value.timezone;
      if (result.value.state) {
        const original = result.value.state;
        const data = JSON.parse(original);
        if (data.version === 1 && data.currency !== 'AUD') {
          if (
            data.currency ||
            !window.confirm(
              'This older workspace has no currency marker and may contain Canadian dollar amounts. Confirm only if every amount is already in AUD. No conversion will occur. Cancel to download the original for review.',
            )
          ) {
            const file = URL.createObjectURL(new Blob([original], { type: 'application/json' }));
            const link = document.createElement('a');
            link.href = file;
            link.download = 'workspace-currency-review.json';
            link.click();
            setTimeout(() => URL.revokeObjectURL(file), 1000);
            conflict = true;
            throw Error('Workspace paused for currency review. The original has not been changed.');
          }
          await request({ method: 'backup', id: 'before-aud', args: {} });
          data.currency = 'AUD';
          result.value.state = JSON.stringify(data);
          await request({ method: 'save', id: 'confirm-aud', args: { state: result.value.state } });
        }
      }
    }
    if (message.method === 'australia' && message.args.action === 'save')
      window.vectorZone = result.value.settings.timezone;
    if (message.method === 'export' && result.value?.saved && typeof result.value.text === 'string') {
      const url = URL.createObjectURL(new Blob([result.value.text], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'marketplace-ai-backup.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return result.value;
  }
  window.webkit = window.webkit || {};
  window.webkit.messageHandlers = window.webkit.messageHandlers || {};
  window.webkit.messageHandlers.vector = {
    postMessage(message) {
      const run = () => request(message);
      const pending = message.method === 'save' ? (saveChain = saveChain.catch(() => {}).then(run)) : run();
      pending.then(
        (value) => deliver({ id: message.id, ok: true, value }),
        (error) => deliver({ id: message.id, ok: false, error: String(error.message || error) }),
      );
    },
  };
  function openWorker() {
    if (document.getElementById('vector-worker')) return;
    const panel = document.createElement('dialog');
    panel.id = 'vector-worker';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Find listings');
    Object.assign(panel.style, {
      position: 'fixed',
      inset: '6% 0',
      margin: 'auto',
      width: 'min(640px,94vw)',
      boxSizing: 'border-box',
      overflowWrap: 'anywhere',
      zIndex: '10000',
      overflow: 'auto',
      background: '#10212c',
      color: '#e7f4f6',
      border: '1px solid #42636d',
      borderRadius: '16px',
      padding: '24px',
      boxShadow: '0 20px 80px #000b',
      font: '14px system-ui',
    });
    panel.innerHTML = `<style>
    #vector-worker {box-sizing:border-box;line-height:1.55!important;box-shadow:0 0 0 100vmax #030b13bb!important}
    #vector-worker h2{font:600 23px/1.15 system-ui;color:white;margin:4px 0 18px;letter-spacing:-.04em}
    #vector-worker p{color:#aec4d0;margin:14px 0}
    #vector-worker button{background:#1f3a4b;border:1px solid #395766;color:white;cursor:pointer;padding:9px 13px;border-radius:8px;font:600 13px system-ui}
    #vector-worker button[type=submit]{background:#6de2cc;color:#09242b;border-color:transparent}
    #vector-worker button:hover{filter:brightness(1.1)}
    #vector-worker form{border-block:1px solid #34515c;padding:16px 0;margin:18px 0}
    #vector-worker label{display:block;font:500 14px/1.6 system-ui;color:#c9dde4;margin-bottom:10px}
    #vector-worker input:not([type=checkbox]){display:block;margin-top:4px;box-sizing:border-box;width:100%;background:#081722;color:#fff;padding:10px;border-radius:7px;border:1px solid #42636d;font:16px system-ui}
    #vector-worker input[type=checkbox]{accent-color:#6de2cc;width:16px;height:16px;vertical-align:middle}
    #vector-worker [data-error]{color:#ffb39e}
    #vector-worker [data-status]{color:#6de2cc;font-weight:600}
    #vector-worker a{display:inline-block;margin:12px 6px}
    #vector-worker ul{padding-left:18px}
    #vector-worker li{margin:10px 0}
    #vector-worker li span{display:block;color:#adc7cf;user-select:all}
    </style><button type="button" data-close style="float:right">Close</button><h2>Find Marketplace listings</h2><p>Find and review only. No seller messages are sent. Set the same location and radius in Marketplace before queuing a search.</p><p data-area></p><form><label>Search terms <input name="query" required maxlength="120"></label> <label>Delay in minutes <input name="delay" type="number" min="0" max="10080" value="0"></label><p><label><input type="checkbox" name="consent" required> I authorise this find-only search.</label></p><p><label><input type="checkbox" name="review"> Use my AI automation settings to review up to 10 listing titles. Provider charges may apply.</label></p><button type="submit">Queue search</button></form><p role="alert" data-error></p><p data-status>Loading…</p><button type="button" data-pause>Pause</button> <a href="/desktop/" style="color:#9bf5e8">Open browser for sign-in or verification</a><div data-jobs></div>`;
    document.body.append(panel);
    panel.showModal?.();
    let timer,
      busy = false,
      serial = 0;
    panel.querySelector('[data-close]').focus();
    panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') panel.querySelector('[data-close]').click();
    });
    const error = panel.querySelector('[data-error]'),
      status = panel.querySelector('[data-status]'),
      jobs = panel.querySelector('[data-jobs]'),
      pause = panel.querySelector('[data-pause]');
    const call = async (args) => request({ id: 'worker-' + ++serial, method: 'worker', args });
    let lastJobs;
    const show = async () => {
      if (busy || !panel.isConnected) return;
      busy = true;
      try {
        const state = await call({ action: 'status' });
        if (!panel.isConnected) return;
        const area = panel.querySelector('[data-area]');
        area.textContent = state.place
          ? state.place.name +
            ', ' +
            state.place.state +
            ' ' +
            state.place.postcode +
            ' · ' +
            state.settings.radiusKm +
            ' km · Local pickup ' +
            (state.settings.pickup ? 'available' : 'unavailable')
          : 'Choose a search area in Location & costs.';
        status.textContent = state.paused
          ? 'Paused · ' +
            ({
              location: 'Check the area and kilometre radius in Marketplace, then resume.',
              manual: 'Close the desktop before resuming.',
              challenge: 'Sign in or complete verification, then resume.',
            }[state.reason] || 'Resume when ready.')
          : state.reason === 'offline'
            ? 'Waiting for the companion. Connect in Chromium.'
            : 'Search queue active';
        pause.textContent = state.paused ? 'Resume' : 'Pause';
        pause.dataset.action = state.paused ? 'resume' : 'pause';
        const snapshot = JSON.stringify(state.jobs);
        if (snapshot === lastJobs) return;
        lastJobs = snapshot;
        jobs.replaceChildren();
        for (const job of state.jobs || []) {
          const card = document.createElement('article');
          Object.assign(card.style, {
            borderTop: '1px solid #34515c',
            marginTop: '16px',
            paddingTop: '12px',
          });
          const heading = document.createElement('strong');
          heading.textContent =
            job.query +
            ' · ' +
            job.state +
            (job.area
              ? ' · ' +
                job.area.name +
                ' ' +
                job.area.state +
                ' ' +
                job.area.postcode +
                ' · ' +
                job.area.radiusKm +
                ' km'
              : '') +
            (job.state === 'queued'
              ? ' · ' +
                new Date(job.dueAt).toLocaleString('en-AU', {
                  timeZone: state.settings?.timezone,
                  timeZoneName: 'short',
                })
              : '');
          card.append(heading);
          if (job.review && job.state === 'completed') {
            const note = document.createElement('p');
            note.textContent = [
              'AI review',
              job.review.status,
              job.review.provider,
              job.review.source,
              job.review.fallbackUsed ? 'backup provider' : '',
              job.review.reason?.replaceAll('_', ' '),
              job.review.text,
            ]
              .filter(Boolean)
              .join(' · ');
            card.append(note);
          }
          if (['queued', 'running'].includes(job.state)) {
            const cancel = document.createElement('button');
            cancel.textContent = 'Cancel';
            cancel.type = 'button';
            cancel.style.marginLeft = '12px';
            cancel.onclick = () => act({ action: 'cancel', id: job.id });
            card.append(cancel);
          }
          if (job.state === 'completed' && !job.items?.length) card.append(' · No listings found');
          if (job.state === 'failed') card.append(' · Check Marketplace in the browser before trying again.');
          const list = document.createElement('ul');
          for (const item of job.items || []) {
            const li = document.createElement('li');
            li.textContent = item.title;
            try {
              const u = new URL(item.url);
              if (
                u.origin === 'https://www.facebook.com' &&
                !u.username &&
                !u.password &&
                /^\/marketplace\/item\/\d+\/?$/.test(u.pathname) &&
                !u.search &&
                !u.hash
              ) {
                const label = document.createElement('span');
                label.textContent = ' · ' + u.href;
                li.append(label);
              }
            } catch {}
            if (window.openAustralia && window.vectorTravel) {
              const calculate = document.createElement('button');
              calculate.type = 'button';
              calculate.textContent = 'Calculate deal';
              calculate.onclick = () => {
                panel.querySelector('[data-close]').click();
                window.openAustralia(
                  (args) => request({ id: 'au-' + crypto.randomUUID(), method: 'australia', args }),
                  { item },
                );
              };
              li.append(' ', calculate);
            }
            list.append(li);
          }
          card.append(list);
          jobs.append(card);
        }
        error.textContent = '';
      } catch (e) {
        error.textContent = e.message;
      } finally {
        busy = false;
      }
    };
    const act = async (args) => {
      try {
        error.textContent = '';
        await call(args);
        await show();
      } catch (e) {
        error.textContent = e.message;
      }
    };
    panel.querySelector('[data-close]').onclick = () => {
      clearInterval(timer);
      panel.close?.();
      panel.remove();
      workerButtonFocus();
    };
    function workerButtonFocus() {
      [...document.querySelectorAll('#vector-linux-preview button')]
        .find((b) => b.textContent === 'Find listings')
        ?.focus();
    }
    pause.onclick = () => act({ action: pause.dataset.action });
    panel.querySelector('form').onsubmit = (event) => {
      event.preventDefault();
      const f = new FormData(event.currentTarget);
      if (!f.get('consent')) return;
      event.currentTarget.elements.consent.checked = false;
      event.currentTarget.elements.review.checked = false;
      act({
        action: 'enqueue',
        query: String(f.get('query')).trim(),
        delayMinutes: Number(f.get('delay')),
        permission: 'find_only',
        review: f.has('review'),
      });
    };
    void show();
    timer = setInterval(show, 3000);
  }
  window.vectorLinuxReady = () => {
    const notice = document.createElement('div');
    notice.setAttribute('role', 'status');
    notice.id = 'vector-linux-preview';
    notice.append(
      window.VECTOR_PLATFORM
        ? 'Your workspace · Find-only search available. '
        : 'Linux local preview · Inventory is available. AI and Marketplace automation are disconnected. ',
    );
    const browserLink = document.createElement('a');
    browserLink.href = '/desktop/';
    browserLink.textContent = 'Open Facebook browser';
    browserLink.style.color = '#a6fff2';
    browserLink.style.fontWeight = '600';
    notice.append(browserLink);
    const australia = document.createElement('button');
    australia.type = 'button';
    australia.textContent = 'Location & costs';
    Object.assign(australia.style, {
      marginLeft: '14px',
      padding: '6px 12px',
      borderRadius: '6px',
      background: '#133444',
      color: '#a6fff2',
      border: '1px solid #76cfc9',
      cursor: 'pointer',
      font: '600 13px system-ui',
    });
    australia.onclick = () =>
      window.openAustralia((args) => request({ id: 'au-' + Date.now(), method: 'australia', args }));
    notice.append(australia);
    if (window.VECTOR_PLATFORM) {
      const workerButton = document.createElement('button');
      workerButton.textContent = 'Find listings';
      workerButton.type = 'button';
      Object.assign(workerButton.style, {
        marginLeft: '16px',
        padding: '6px 12px',
        cursor: 'pointer',
        background: '#6de2cc',
        border: 0,
        borderRadius: '6px',
        color: '#09242b',
        font: '600 13px system-ui',
      });
      notice.append(workerButton);
      workerButton.onclick = openWorker;
      const account = document.createElement('a');
      account.href = '/account/?manage';
      account.textContent = 'Account';
      Object.assign(account.style, { color: '#a6fff2', fontWeight: '600', marginLeft: '18px' });
      notice.append(account);
      const integrations = document.createElement('a');
      integrations.href = '/account/integrations.html';
      integrations.textContent = 'AI & calendars';
      Object.assign(integrations.style, { color: '#a6fff2', fontWeight: '600', marginLeft: '18px' });
      notice.append(integrations);
      const logout = document.createElement('button');
      logout.type = 'button';
      logout.textContent = 'Sign out';
      Object.assign(logout.style, {
        marginLeft: '18px',
        border: '1px solid #76cfc9',
        borderRadius: '5px',
        padding: '5px 10px',
        background: 'transparent',
        color: '#fff',
        cursor: 'pointer',
      });
      logout.onclick = async () => {
        logout.disabled = true;
        try {
          const response = await fetch('/api/v1/auth/logout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          });
          if (!response.ok && response.status !== 401) throw Error('Could not sign out. Try again.');
          try {
            localStorage.setItem(logoutKey, String(Date.now()) + Math.random());
          } catch {}
          document.body.replaceChildren();
          window.location.replace('/account/');
        } catch (error) {
          logout.disabled = false;
          alert(error.message);
        }
      };
      notice.append(logout);
    }
    Object.assign(notice.style, {
      position: 'sticky',
      top: '0',
      zIndex: '9999',
      padding: '9px 16px',
      background: '#183442',
      color: '#fff',
      font: '14px system-ui',
      textAlign: 'center',
    });
    document.body.prepend(notice);
    const status = document.querySelector('.mp-sample');
    if (status) status.textContent = 'Local preview';
  };
})();
