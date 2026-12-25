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
      signal:
        message.method === 'worker' && ['status', 'summary'].includes(body.args.action)
          ? AbortSignal.timeout(10000)
          : undefined,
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
  function openLocation() {
    window.openAustralia?.((args) => request({ id: 'au-' + Date.now(), method: 'australia', args }));
  }

  function queueMessage({ areaReady, reason, paused, queued, running }) {
    if (!areaReady) return 'Choose a locality and radius in Location & costs.';
    const count = running ? 'Searching · ' + queued + ' queued' : queued + ' queued';
    if (paused) {
      const hint =
        {
          location: 'Check the area and radius in the browser before resuming.',
          manual: 'Close the desktop, then resume in Find listings.',
          challenge: 'Complete verification in the browser before resuming.',
        }[reason] || 'Resume in Find listings when ready.';
      return 'Paused · ' + count + ' · ' + hint;
    }
    if (reason === 'offline') return count + ' · Connect the companion in the browser.';
    return queued || running ? count : 'Queue empty · Use Find listings to start.';
  }

  let summaryVersion = 0;
  function displayQueue(text) {
    const label = document.getElementById('vector-queue-status');
    if (label && label.textContent !== text) label.textContent = text;
  }
  async function refreshQueue() {
    if (document.hidden || document.getElementById('vector-worker')) return;
    const version = ++summaryVersion;
    try {
      const state = await request({
        id: 'summary-' + version,
        method: 'worker',
        args: { action: 'summary' },
      });
      if (version === summaryVersion) displayQueue(queueMessage(state));
    } catch {
      if (version === summaryVersion) displayQueue('Queue unavailable · Retrying automatically.');
    }
  }

  function openWorker(opener = document.activeElement) {
    if (document.getElementById('vector-worker')) return;
    summaryVersion++;
    const panel = document.createElement('dialog');
    panel.id = 'vector-worker';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-labelledby', 'vector-worker-title');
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
    #vector-worker button:not(:disabled):hover{filter:brightness(1.1)}
    #vector-worker button:disabled{background:#243746;color:#a9bdc5;cursor:default}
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
    </style><button type="button" data-close style="float:right">Close</button><h2 id="vector-worker-title">Find Marketplace listings</h2><p>Find and review only. Set the same locality and radius in Marketplace before queuing a search.</p><p data-area>Checking saved search area…</p><button type="button" data-setup>Set up search area</button><form><label>Search terms <input name="query" required maxlength="120"></label> <label>Delay in minutes <input name="delay" type="number" min="0" max="10080" value="0"></label><p><label><input type="checkbox" name="consent" required> I authorise this find-only search.</label></p><p><label><input type="checkbox" name="review"> Use my AI automation settings to review up to 10 listing titles. Provider charges may apply.</label></p><button type="submit" disabled>Queue search</button></form><p role="alert" data-error></p><p role="status" data-status>Loading search queue…</p><button type="button" data-pause disabled>Pause</button> <a href="/desktop/" style="color:#9bf5e8">Open Facebook browser</a><div data-jobs></div>`;
    document.body.append(panel);
    panel.showModal?.();
    let timer,
      busy = false,
      serial = 0,
      areaReady = false,
      submitting = false;
    panel.querySelector('[data-close]').focus();
    panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        panel.querySelector('[data-close]').click();
      }
    });
    panel.addEventListener('cancel', (event) => {
      event.preventDefault();
      panel.querySelector('[data-close]').click();
    });
    const error = panel.querySelector('[data-error]'),
      status = panel.querySelector('[data-status]'),
      jobs = panel.querySelector('[data-jobs]'),
      pause = panel.querySelector('[data-pause]'),
      submit = panel.querySelector('button[type="submit"]'),
      setup = panel.querySelector('[data-setup]');
    setup.onclick = () => {
      panel.querySelector('[data-close]').click();
      openLocation();
    };
    const call = async (args) => request({ id: 'worker-' + ++serial, method: 'worker', args });
    let lastJobs;
    const show = async () => {
      if (busy || !panel.isConnected) return;
      busy = true;
      try {
        const state = await call({ action: 'status' });
        if (!panel.isConnected) return;
        const area = panel.querySelector('[data-area]');
        const radius = state.settings?.radiusKm;
        areaReady = Boolean(state.place && !state.place.postalOnly && Number.isFinite(radius) && radius > 0);
        submit.disabled = !areaReady || submitting;
        pause.disabled = state.paused && !areaReady;
        setup.textContent = areaReady ? 'Edit search area' : 'Set up search area';
        area.textContent = areaReady
          ? state.place.name +
            ', ' +
            state.place.state +
            ' ' +
            state.place.postcode +
            ' · ' +
            state.settings.radiusKm +
            ' km · Local pickup ' +
            (state.settings.pickup ? 'available' : 'unavailable')
          : state.place?.postalOnly
            ? 'Choose a geographic locality to queue searches.'
            : 'Search area not configured. Save a locality and radius to queue searches.';
        const nextStatus = queueMessage({
          ...state,
          areaReady,
          queued: state.jobs.filter((job) => job.state === 'queued').length,
          running: state.jobs.some((job) => job.state === 'running'),
        });
        displayQueue(nextStatus);
        if (status.textContent !== nextStatus) status.textContent = nextStatus;
        pause.textContent = state.paused ? 'Resume' : 'Pause';
        pause.dataset.action = state.paused ? 'resume' : 'pause';
        if (error.dataset.loadError) {
          delete error.dataset.loadError;
          error.textContent = '';
        }
        const snapshot = JSON.stringify([state.jobs, state.settings?.timezone, areaReady]);
        if (snapshot === lastJobs) return;
        lastJobs = snapshot;
        const active = document.activeElement;
        const focusKey = jobs.contains(active) ? active?.dataset.workerFocus : null;
        jobs.replaceChildren();
        if (!state.jobs.length) {
          const empty = document.createElement('p');
          empty.textContent = areaReady
            ? 'No searches yet. Enter terms above and confirm a find-only search.'
            : 'No searches yet. Save a search area to get started.';
          jobs.append(empty);
        }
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
            cancel.dataset.workerFocus = 'cancel:' + job.id;
            cancel.setAttribute('aria-label', 'Cancel search for ' + job.query);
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
              calculate.dataset.workerFocus = 'deal:' + job.id + ':' + item.url;
              calculate.setAttribute('aria-label', 'Calculate deal for ' + item.title);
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
        if (focusKey) {
          const next = [...jobs.querySelectorAll('[data-worker-focus]')].find(
            (button) => button.dataset.workerFocus === focusKey,
          );
          (next || pause).focus({ preventScroll: true });
        }
      } catch (e) {
        displayQueue('Queue unavailable · Retrying automatically.');
        areaReady = false;
        submit.disabled = true;
        pause.disabled = true;
        error.dataset.loadError = 'true';
        error.textContent = e.message;
        if (status.textContent !== 'Search status unavailable. Retrying…')
          status.textContent = 'Search status unavailable. Retrying…';
      } finally {
        busy = false;
      }
    };
    const act = async (args) => {
      try {
        error.textContent = '';
        await call(args);
        await show();
        return true;
      } catch (e) {
        error.textContent = e.message;
        return false;
      }
    };
    panel.querySelector('[data-close]').onclick = () => {
      clearInterval(timer);
      panel.close?.();
      panel.remove();
      if (opener?.isConnected) opener.focus();
      else document.querySelector('#vector-linux-preview [data-linux-search]')?.focus();
    };
    pause.onclick = () => {
      if (!pause.disabled) void act({ action: pause.dataset.action });
    };
    panel.querySelector('form').onsubmit = async (event) => {
      event.preventDefault();
      if (!areaReady || submitting) return;
      const form = event.currentTarget;
      if (!form.reportValidity()) return;
      const f = new FormData(form);
      const query = String(f.get('query') || '').trim();
      if (!f.get('consent') || !query) return;
      submitting = true;
      submit.disabled = true;
      try {
        if (
          await act({
            action: 'enqueue',
            query,
            delayMinutes: Number(f.get('delay')),
            permission: 'find_only',
            review: f.has('review'),
          })
        ) {
          form.elements.consent.checked = false;
          form.elements.review.checked = false;
        }
      } finally {
        submitting = false;
        submit.disabled = !areaReady;
      }
    };
    void show();
    timer = setInterval(show, 3000);
  }
  function setupLinuxDashboard() {
    const dashboard = document.getElementById('marketplace-flight-deck');
    if (!dashboard || dashboard.dataset.linuxNavigation) return;
    dashboard.dataset.linuxNavigation = 'true';

    const unavailable = [
      '.mp-autopilot',
      '#mp-core',
      '#mp-command',
      '#mp-activate',
      '#mp-work-toggle',
      '#native-sync',
      '#native-stop',
      '#native-data',
      '#link-owned',
      '#vx-monitor',
      '#mp-manual-form',
      '#inv-bulk-mode',
      '#inv-apply',
      '#inv-rules',
      '#pricing-research',
      '#pricing-research + p',
      '.mp-nav [data-view="Buying"]',
      '.mp-nav [data-view="Selling"]',
    ].join(',');
    const unavailableLabel =
      /^(?:Import my listings|Finish import(?: \(\d+\))?|Organize with AI|Publish listing|Sync conversations|Open data folder|Open Marketplace ↗)$/i;
    const unavailableForm = '#mp-command, #owned-form';
    const connections = () => location.assign('/account/integrations.html');
    const bookings = () => location.assign('/account/integrations.html#bookings');
    const destinations = [
      ['[data-view="Discover"], [data-section="Activity"]', openWorker],
      ['[data-section="Connections"], #mp-provider', connections],
      ['[data-section="Pickups"], #source-pickups', bookings],
    ];
    const isUnavailable = (button) =>
      button.matches(unavailable) || unavailableLabel.test(button.textContent.trim());

    function hide(element) {
      if (element.hasAttribute('data-linux-unavailable')) return;
      element.setAttribute('data-linux-unavailable', '');
      element.hidden = true;
    }

    const title = dashboard.querySelector('#mp-title');
    if (title) {
      title.setAttribute('aria-level', '1');
      const trail = document.createElement('nav');
      trail.className = 'workspace-path';
      trail.setAttribute('aria-label', 'Breadcrumb');
      const home = document.createElement('button');
      home.type = 'button';
      home.textContent = 'Workspace';
      home.onclick = () => dashboard.querySelector('[data-view="Stock"]')?.click();
      const current = document.createElement('span');
      current.setAttribute('aria-current', 'page');
      trail.append(home, ' / ', current);
      title.parentElement.before(trail);
      const updatePage = () => {
        const page = title.textContent.trim();
        trail.hidden = page === 'Inventory' || !page;
        current.textContent = page;
        document.title = page + ' · Marketplace AI';
      };
      new MutationObserver(updatePage).observe(title, {
        childList: true,
        characterData: true,
        subtree: true,
      });
      updatePage();
    }

    function decorate() {
      if (typeof intakePolicy === 'object') intakePolicy.mode = 'store';
      for (const select of dashboard.querySelectorAll(
        '#inv-intake-mode, [data-row-mode], #inv-edit select[name="policy"]',
      )) {
        // Keep the prior policy intact when editing an existing record.
        if (!select.closest('#inv-edit')) select.value = 'store';
        hide(select.closest('label,td') || select);
      }
      const strategy = dashboard.querySelector('#pricing-strategy')?.closest('label');
      if (strategy) hide(strategy);
      for (const heading of dashboard.querySelectorAll('#inv-preview-rows th')) {
        if (heading.textContent === 'Workflow') hide(heading);
      }
      dashboard.querySelectorAll(unavailable).forEach(hide);
      for (const button of dashboard.querySelectorAll('button')) {
        if (isUnavailable(button)) hide(button);
        if (!window.VECTOR_PLATFORM && destinations.some(([selector]) => button.matches(selector)))
          hide(button);
      }
      const backup = dashboard.querySelector('#native-export');
      if (backup) {
        if (backup.textContent !== 'Download backup') backup.textContent = 'Download backup';
        const hostBackup = dashboard.querySelector('#native-backup');
        if (hostBackup && hostBackup.textContent !== 'Back up on host')
          hostBackup.textContent = 'Back up on host';
        const copy = dashboard.querySelector('#mp-settings p');
        const text =
          'Your workspace is saved on the host. Download a backup to this device or create one on the host.';
        if (copy && copy.textContent !== text) copy.textContent = text;
      }
      for (const region of dashboard.querySelectorAll('.inv-scroll:not([tabindex])')) {
        region.tabIndex = 0;
        region.setAttribute('role', 'region');
        const title = region.closest('#inv-preview-rows')
          ? 'Import preview'
          : region.querySelector('[data-stock-edit]')
            ? 'Inventory'
            : 'Sales';
        region.setAttribute('aria-label', title + ' table. Scroll horizontally for more columns.');
        if (title === 'Inventory') region.classList.add('linux-stock-table');
      }
    }

    dashboard.addEventListener(
      'click',
      (event) => {
        const button = event.target.closest?.('button');
        if (!button) return;
        const destination = destinations.find(([selector]) => button.matches(selector));
        if (!destination && !isUnavailable(button) && !button.closest('[data-linux-unavailable]')) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (destination && !button.closest('[data-linux-unavailable]')) destination[1](button);
      },
      true,
    );
    dashboard.addEventListener(
      'submit',
      (event) => {
        if (!event.target.matches(unavailableForm)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      true,
    );
    if (window.VECTOR_PLATFORM) {
      window.openConnections = connections;
      window.openPickups = bookings;
      window.openActivity = () => openWorker();
      window.openHunt = openLocation;
      if (typeof window.navigate === 'function') {
        const navigateDashboard = window.navigate;
        window.navigate = (view, ...args) => {
          if (view === 'Discover') return openWorker();
          return navigateDashboard(view, ...args);
        };
      }
    }
    new MutationObserver(decorate).observe(dashboard, { subtree: true, childList: true });
    decorate();
  }

  window.vectorLinuxReady = () => {
    const notice = document.createElement('div');
    notice.setAttribute('role', 'navigation');
    notice.setAttribute('aria-label', 'Workspace shortcuts');
    notice.id = 'vector-linux-preview';
    if (window.VECTOR_PLATFORM) {
      const status = document.createElement('span');
      status.id = 'vector-queue-status';
      status.setAttribute('role', 'status');
      status.textContent = 'Checking queue…';
      notice.append(status, ' ');
    } else {
      const mode = document.createElement('span');
      mode.textContent = 'Linux local preview · Inventory only. Automation is off.';
      notice.append(mode);
    }
    const browserLink = document.createElement('a');
    browserLink.href = '/desktop/';
    browserLink.textContent = 'Open Facebook browser';
    notice.append(browserLink);
    const australia = document.createElement('button');
    australia.type = 'button';
    australia.textContent = 'Location & costs';
    australia.onclick = openLocation;
    notice.append(australia);
    if (window.VECTOR_PLATFORM) {
      const workerButton = document.createElement('button');
      workerButton.textContent = 'Find listings';
      workerButton.type = 'button';
      notice.append(workerButton);
      workerButton.dataset.linuxSearch = 'true';
      workerButton.onclick = () => openWorker(workerButton);
      const account = document.createElement('a');
      account.href = '/account/?manage';
      account.textContent = 'Account';
      notice.append(account);
      const integrations = document.createElement('a');
      integrations.href = '/account/integrations.html';
      integrations.textContent = 'AI & calendars';
      notice.append(integrations);
      const logout = document.createElement('button');
      logout.type = 'button';
      logout.textContent = 'Sign out';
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
          let errorBox = notice.querySelector('[role=alert]');
          if (!errorBox) {
            errorBox = document.createElement('p');
            errorBox.setAttribute('role', 'alert');
            notice.append(errorBox);
          }
          errorBox.textContent = error.message;
        }
      };
      notice.append(logout);
    }
    document.body.prepend(notice);
    setupLinuxDashboard();
    if (window.VECTOR_PLATFORM && document.getElementById('marketplace-flight-deck')) {
      void refreshQueue();
      setInterval(refreshQueue, 15000);
      document.addEventListener('visibilitychange', refreshQueue);
      document.addEventListener('vector-area-saved', refreshQueue);
    }
    const status = document.querySelector('.mp-sample');
    if (status) status.textContent = 'Local preview';
  };
})();
