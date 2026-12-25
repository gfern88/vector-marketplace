(() => {
  'use strict';

  const dollars = (value) => (value == null ? '' : (value / 100).toFixed(2));
  const amount = (value) =>
    'A$' + (value / 100).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function allowance(label, limit, reserved, render) {
    const metrics = [];
    if (!Number.isSafeInteger(limit)) metrics.push(['No daily limit configured']);
    else {
      metrics.push(['Daily allowance', amount(limit)]);
      if (Number.isSafeInteger(reserved)) {
        metrics.push(['Reserved', amount(reserved)], ['Remaining', amount(Math.max(0, limit - reserved))]);
      } else metrics.push(['Balance unavailable']);
    }
    return render
      ? render(label, metrics)
      : [label, ...metrics.map((metric) => metric.join(' '))].join(' · ');
  }
  function nextReset(resetAt, zone) {
    if (!resetAt) return 'Resets at midnight UTC.';
    const display = new Intl.DateTimeFormat('en-AU', {
      timeZone: zone,
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    return 'Next reset at midnight UTC · ' + display.format(new Date(resetAt)) + ' (' + zone + ')';
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = { allowance, nextReset };
    return;
  }

  const reset = () => {
    document.body.replaceChildren();
    location.replace('/account/');
  };
  window.addEventListener('storage', (e) => {
    if (e.key === 'vector-platform-logout' && e.newValue) reset();
  });
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) reset();
  });
  const get = (id) => document.getElementById(id);
  const apiProviders = { openai: 'OpenAI', anthropic: 'Anthropic' };
  const cliProviders = { codex: 'Codex', claude: 'Claude Code' };
  const apiCards = get('api-connections');
  const sharedCards = get('shared-connections');
  const cliCards = get('cli-cards');
  const promptForm = get('integration-prompt-form');
  const output = get('integration-output');
  const choices = new Map();
  let preferredConnection = '';
  promptForm.elements.connection.onchange = (event) => {
    preferredConnection = event.target.value;
  };
  let user;
  let apiAvailable = [];
  let cliAvailable = {};

  const admin = () => user.role === 'admin';
  const ready = new Set();
  const busy = new Set();
  function syncControls() {
    for (const button of apiCards.querySelectorAll('button'))
      button.disabled = !ready.has('ai') || busy.has(apiCards);
    for (const button of cliCards.querySelectorAll('button'))
      button.disabled = !ready.has('cli') || busy.has(cliCards) || !cliAvailable[button.dataset.logout];
    const spending = admin() ? sharedCapForm : automationForm;
    const editable = ready.has('spending') && (admin() || ready.has('ai')) && !busy.has(spending);
    get('review-reason').textContent =
      !admin() && ready.has('spending') && !ready.has('ai')
        ? 'Verify AI provider status above to edit these settings.'
        : '';
    for (const control of spending.elements) control.disabled = !editable;
    promptForm.querySelector('button').disabled = !choices.size || busy.has(promptForm);
    get('prompt-reason').textContent = choices.size ? '' : 'Connect an available provider to send a prompt.';
  }

  // Refresh only the affected service. Keep the last verified snapshot visible but inert on error.
  function monitor(key, label, target, load) {
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    message.tabIndex = -1;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'Retry ' + label;
    target.before(message, retry);
    let verified = '';
    async function refresh() {
      ready.delete(key);
      retry.hidden = true;
      message.dataset.state = 'loading';
      message.textContent = 'Checking ' + label + '…';
      if (key !== 'spending') updateChoices();
      syncControls();
      try {
        const summary = await load();
        verified = summary + ' · Verified ' + new Date().toLocaleTimeString('en-AU');
        ready.add(key);
        message.dataset.state = 'success';
        message.textContent = verified;
      } catch {
        message.dataset.state = 'error';
        message.textContent =
          label + ' unavailable. ' + (verified ? 'Last known state: ' + verified : 'No verified status yet.');
        retry.hidden = false;
      }
      if (key !== 'spending') updateChoices();
      syncControls();
    }
    retry.onclick = () => {
      message.focus();
      void refresh();
    };
    return refresh;
  }
  let refreshApi, refreshCli, refreshAutomation;
  function parseAud(value, allowBlank = false) {
    const text = String(value).trim();
    if (!text && allowBlank) return null;
    if (!/^\d+(?:\.\d{1,2})?$/.test(text))
      throw new Error('Enter an AUD amount with up to two decimal places.');
    const [whole, fraction = ''] = text.split('.');
    const amount = Number(whole) * 100 + Number((fraction + '00').slice(0, 2));
    if (!Number.isSafeInteger(amount)) throw new Error('AUD amount is too large.');
    return amount;
  }
  const automationForm = get('automation-form');
  const sharedCapForm = get('shared-cap-form');
  let automationState = null;
  const choiceValue = (choice) => (choice ? choice.provider + ':' + choice.source : '');
  function parseChoice(value) {
    const [provider, source] = value.split(':');
    return Object.hasOwn(apiProviders, provider) && ['personal', 'shared'].includes(source)
      ? { provider, source }
      : null;
  }
  function updateAutomationChoices() {
    for (const name of ['primary', 'backup']) {
      const select = automationForm.elements[name],
        current = select.value;
      select.replaceChildren(new Option(name === 'primary' ? 'Choose a provider' : 'No backup', ''));
      for (const item of apiAvailable)
        select.add(
          new Option(
            `${apiProviders[item.provider]} · ${item.source === 'shared' ? 'Shared billing' : 'Personal billing'}`,
            choiceValue(item),
          ),
        );
      const selected = current || (!ready.has('spending') ? choiceValue(automationState?.[name]) : '');
      if (selected && ![...select.options].some((o) => o.value === selected)) {
        const missing = new Option('Unavailable provider · ' + selected, selected);
        missing.disabled = true;
        select.add(missing);
      }
      select.value = selected;
    }
  }
  function renderActivity(activity) {
    const container = get('automation-activity');
    container.replaceChildren();
    const heading = document.createElement('h3');
    heading.textContent = 'Recent AI activity';
    container.append(heading);
    if (!activity?.length) {
      const p = document.createElement('p');
      p.textContent = 'No automatic reviews yet.';
      container.append(p);
      return;
    }
    const list = document.createElement('ul');
    list.className = 'automation-activity';
    for (const entry of activity) {
      const item = document.createElement('li');
      const time = entry.createdAt ? new Date(entry.createdAt).toLocaleString('en-AU') : '';
      const payer =
        entry.source === 'shared'
          ? 'shared billing'
          : entry.source === 'personal'
            ? 'personal billing'
            : 'payer not recorded';
      item.textContent = [
        time,
        entry.provider || 'AI',
        payer,
        entry.event || 'unknown',
        entry.cents == null ? '' : amount(entry.cents),
      ]
        .filter(Boolean)
        .join(' · ');
      list.append(item);
    }
    container.append(list);
  }
  const resetZone = get('reset-zone');
  let customZone = false;
  function selectZone(zone) {
    if (![...resetZone.options].some((item) => item.value === zone)) resetZone.add(new Option(zone, zone));
    resetZone.value = zone;
  }
  for (const zone of Intl.supportedValuesOf('timeZone').filter((zone) => zone.startsWith('Australia/'))) {
    resetZone.add(new Option(zone, zone));
  }
  selectZone(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  window.addEventListener('workspace-timezone', ({ detail }) => {
    if (!detail || customZone) return;
    selectZone(detail);
    showSpending();
  });
  resetZone.onchange = () => {
    customZone = true;
    showSpending();
  };
  automationForm.addEventListener('change', showSpending);
  function balancePanel(title, metrics) {
    const panel = document.createElement('div');
    panel.className = 'balance';
    const heading = document.createElement('h3');
    heading.textContent = title;
    panel.append(heading);
    const list = document.createElement('dl');
    for (const [label, value] of metrics) {
      if (!value) {
        const note = document.createElement('p');
        note.textContent = label;
        panel.append(note);
        continue;
      }
      const pair = document.createElement('div');
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      term.textContent = label;
      description.textContent = value;
      pair.append(term, description);
      list.append(pair);
    }
    if (list.childElementCount) panel.append(list);
    return panel;
  }
  function showSpending() {
    if (!automationState) return;
    const state = automationState;
    const lines = [];
    const panels = document.createElement('div');
    panels.className = 'balances';
    if (!admin()) {
      panels.append(
        allowance('Workspace reviews', state.dailyCapCents, state.reservedTodayCents, balancePanel),
      );
      for (const name of ['primary', 'backup']) {
        if (name === 'backup' && !automationForm.elements.fallbackEnabled.checked) continue;
        const selected = automationForm.elements[name].value;
        const item = apiAvailable.find((entry) => choiceValue(entry) === selected);
        if (!item) continue;
        const payer = item.source === 'shared' ? 'Shared billing' : 'Personal billing';
        const cost =
          item.maxRequestCostCents == null
            ? 'No estimate set'
            : amount(item.maxRequestCostCents) + ' reserved per attempt';
        lines.push(
          (name === 'primary' ? 'Primary' : 'Backup') +
            ' · ' +
            apiProviders[item.provider] +
            ' · ' +
            payer +
            ' · ' +
            cost,
        );
      }
    }
    if (admin()) {
      panels.append(
        allowance(
          'Shared billing · All workspaces',
          state.sharedDailyCapCents,
          state.sharedReservedTodayCents,
          balancePanel,
        ),
      );
    } else {
      const cap = state.sharedDailyCapCents;
      lines.push(cap == null ? 'Shared billing is not configured.' : 'Shared daily limit across all workspaces · ' + amount(cap));
      lines.push('Shared reviews use both allowances. Personal reviews use the workspace allowance only.');
    }
    lines.push(nextReset(state.nextResetAt, resetZone.value));
    get('automation-spend').replaceChildren(
      panels,
      ...lines.map((text) => {
        const p = document.createElement('p');
        p.textContent = text;
        return p;
      }),
    );
  }
  // Shared manual prompts also reserve funds. Refresh the snapshot without
  // replacing a partly edited form or changing a saved policy.
  async function refreshBalances() {
    const previous = automationState;
    if (!previous || !ready.has('spending')) return;
    try {
      const state = await command('ai', { action: 'automationStatus' });
      if (previous !== automationState) return;
      automationState = state;
    } catch {
      if (previous !== automationState) return;
      previous.sharedReservedTodayCents = null;
    }
    showSpending();
  }
  async function loadAutomation() {
    automationState = await command('ai', { action: 'automationStatus' });
    if (!Object.hasOwn(automationState, 'sharedDailyCapCents')) throw Error();
    if (admin()) {
      sharedCapForm.elements.dailyCap.value = dollars(automationState.sharedDailyCapCents);
      showSpending();
      return 'Shared spending limit loaded';
    }
    if (typeof automationState.enabled !== 'boolean' || !Number.isSafeInteger(automationState.dailyCapCents))
      throw Error();
    updateAutomationChoices();
    automationForm.elements.enabled.checked = !!automationState.enabled;
    automationForm.elements.fallbackEnabled.checked = !!automationState.fallbackEnabled;
    automationForm.elements.primary.value = choiceValue(automationState.primary);
    automationForm.elements.backup.value = choiceValue(automationState.backup);
    automationForm.elements.dailyCap.value = dollars(automationState.dailyCapCents);
    showSpending();
    renderActivity(automationState.activity);
    return automationState.enabled ? 'Automatic reviews enabled' : 'Automatic reviews off';
  }
  automationForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void perform(automationForm, async () => {
      const enabled = automationForm.elements.enabled.checked,
        fallbackEnabled = automationForm.elements.fallbackEnabled.checked;
      const primary = parseChoice(automationForm.elements.primary.value),
        backup = parseChoice(automationForm.elements.backup.value),
        dailyCapCents = parseAud(automationForm.elements.dailyCap.value);
      if (enabled && (!primary || dailyCapCents === 0))
        throw Error('Choose a primary provider and a positive daily cap.');
      if (fallbackEnabled && (!primary || !backup || choiceValue(primary) === choiceValue(backup)))
        throw Error('Choose a different backup provider and payer.');
      await command('ai', {
        action: 'saveAutomation',
        enabled,
        primary,
        backup: fallbackEnabled ? backup : null,
        fallbackEnabled,
        dailyCapCents,
      });
      await refreshAutomation();
      announce('AI review settings saved.');
    });
  });
  sharedCapForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void perform(sharedCapForm, async () => {
      await command('ai', {
        action: 'saveSharedCap',
        dailyCapCents: parseAud(sharedCapForm.elements.dailyCap.value),
      });
      await refreshAutomation();
      announce('Shared AI spending limit saved.');
    });
  });

  function announce(message, error = false) {
    const status = get('integration-status');
    status.textContent = message;
    status.dataset.error = String(error);
  }

  async function readResponse(response) {
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Could not complete this request.');
    return result;
  }

  async function command(service, args) {
    return readResponse(
      await fetch('/api/v1/connections/' + service, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Vector-Workspace': user.id },
        body: JSON.stringify(args),
        signal: ['status', 'automationStatus'].includes(args.action) ? AbortSignal.timeout(15000) : undefined,
      }),
    );
  }

  async function perform(form, action) {
    const group = form.closest('#api-connections, #cli-cards') || form;
    if (busy.has(group) || form.querySelector('button').disabled) return;
    busy.add(group);
    const controls = [...form.querySelectorAll('input, select, button, textarea')];
    const wasDisabled = controls.map((control) => control.disabled);
    controls.forEach((control) => {
      control.disabled = true;
    });
    syncControls();
    group.after(get('integration-status'));
    announce('Working…');
    try {
      await action();
    } catch (error) {
      announce(error.message, true);
    } finally {
      controls.forEach((control, index) => {
        if (control.isConnected) control.disabled = wasDisabled[index];
      });
      busy.delete(group);
      syncControls();
    }
  }

  function updateChoices() {
    const select = promptForm.elements.connection;
    const selected = select.value || preferredConnection;
    choices.clear();
    select.replaceChildren();
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'Choose a provider';
    select.append(option);
    function add(label, service, provider, source) {
      const value = [service, provider, source].join(':');
      const element = document.createElement('option');
      element.value = value;
      element.textContent = label;
      select.append(element);
      choices.set(value, { service, provider, source });
    }
    for (const connection of ready.has('ai') ? apiAvailable : []) {
      const label = connection.source === 'shared' ? 'Shared billing' : 'Personal billing';
      add(`${apiProviders[connection.provider]} · ${label}`, 'ai', connection.provider, connection.source);
    }
    for (const [provider, label] of Object.entries(cliProviders)) {
      if (ready.has('cli') && cliAvailable[provider]) add(`${label} · Workspace CLI`, 'cli', provider);
    }
    if (choices.has(selected)) select.value = selected;
  }

  function makeApiCard(provider, source, connection, readOnly = false) {
    const card = get('api-card').content.firstElementChild.cloneNode(true);
    card.querySelector('h3').textContent = apiProviders[provider] + (readOnly ? ' · Shared' : '');
    const badge = card.querySelector('.integration-badge');
    badge.dataset.ready = String(Boolean(connection));
    badge.textContent = connection ? 'Configured' : 'Not connected';
    card.querySelector('.integration-details').textContent = connection
      ? `${connection.model} · ${connection.usedToday} of ${connection.dailyCap} requests used today (UTC) · ${source === 'shared' ? 'Shared' : 'Personal'} billing · ${connection.maxRequestCostCents == null ? 'No estimate set' : amount(connection.maxRequestCostCents) + ' estimated per request'}`
      : 'Add a model and credential to connect this provider.';
    const form = card.querySelector('form');
    if (readOnly) {
      form.remove();
      return card;
    }
    form.oninput = () => {
      form.dataset.dirty = 'true';
    };
    if (connection) {
      form.elements.model.value = connection.model;
      form.elements.dailyCap.value = connection.dailyCap;
      form.elements.maxRequestCost.value = dollars(connection.maxRequestCostCents);
    }
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!ready.has('ai') || busy.has(apiCards)) return;
      const body = {
        action: 'save',
        provider,
        source,
        model: form.elements.model.value.trim(),
        apiKey: form.elements.apiKey.value,
        dailyCap: form.elements.dailyCap.valueAsNumber,
      };
      form.elements.apiKey.value = '';
      void perform(form, async () => {
        body.maxRequestCostCents = parseAud(form.elements.maxRequestCost.value, true);
        if (body.maxRequestCostCents === 0)
          throw new Error('The per-request cost bound must be greater than zero.');
        await command('ai', body);
        delete form.dataset.dirty;
        await refreshApi();
        announce(`${apiProviders[provider]} connection saved.`);
      });
    });
    const remove = form.querySelector('[data-remove]');
    remove.hidden = !connection;
    remove.addEventListener('click', () => {
      void perform(form, async () => {
        await command('ai', { action: 'remove', provider, source });
        delete form.dataset.dirty;
        await refreshApi();
        announce(`${apiProviders[provider]} connection removed.`);
      });
    });
    return card;
  }

  async function loadApi() {
    const result = await command('ai', { action: 'status' });
    apiAvailable = result.connections.filter(
      (connection) =>
        Object.hasOwn(apiProviders, connection.provider) &&
        ['shared', 'personal'].includes(connection.source),
    );
    const drafts = [...apiCards.querySelectorAll('form')];
    const source = user.role === 'admin' ? 'shared' : 'personal';
    apiCards.replaceChildren(
      ...Object.keys(apiProviders).map((provider) =>
        makeApiCard(
          provider,
          source,
          apiAvailable.find((connection) => connection.provider === provider && connection.source === source),
        ),
      ),
    );
    apiCards.querySelectorAll('form').forEach((form, index) => {
      const draft = drafts[index];
      if (draft?.dataset.dirty) {
        for (const input of draft.querySelectorAll('input')) form.elements[input.name].replaceWith(input);
        form.dataset.dirty = 'true';
      }
    });
    const readonly =
      source === 'personal' ? apiAvailable.filter((connection) => connection.source === 'shared') : [];
    sharedCards.hidden = readonly.length === 0;
    sharedCards.replaceChildren(
      ...readonly.map((connection) => makeApiCard(connection.provider, 'shared', connection, true)),
    );
    updateAutomationChoices();
    showSpending();
    return apiAvailable.length
      ? apiAvailable.length + (apiAvailable.length === 1 ? ' AI connection' : ' AI connections')
      : 'No AI providers connected';
  }

  async function loadCli() {
    const result = await command('cli', { action: 'status' });
    if (Object.keys(cliProviders).some((key) => typeof result[key] !== 'boolean')) throw Error();
    cliAvailable = result;
    cliCards.replaceChildren(
      ...Object.entries(cliProviders).map(([provider, label]) => {
        const card = get('cli-card').content.firstElementChild.cloneNode(true);
        const badge = card.querySelector('.integration-badge');
        const connected = cliAvailable[provider] === true;
        card.querySelector('h3').textContent = label;
        badge.dataset.ready = String(connected);
        badge.textContent = connected ? 'Available' : 'Unavailable';
        const logout = card.querySelector('[data-logout]');
        logout.dataset.logout = provider;
        logout.disabled = !connected;
        logout.addEventListener('click', () => {
          void perform(card, async () => {
            await command('cli', { action: 'logout', provider });
            await refreshCli();
            announce(`${label} signed out.`);
          });
        });
        return card;
      }),
    );
    const count = Object.keys(cliProviders).filter((key) => cliAvailable[key]).length;
    return count
      ? count + (count === 1 ? ' CLI tool available' : ' CLI tools available')
      : 'No CLI tools available';
  }

  promptForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const choice = choices.get(promptForm.elements.connection.value);
    const prompt = promptForm.elements.prompt.value.trim();
    if (!choice || !prompt) return;
    output.textContent = '';
    output.hidden = true;
    void perform(promptForm, async () => {
      const { service, provider, source } = choice;
      const result = await command(service, { action: 'prompt', provider, source, prompt }).finally(() => {
        if (source === 'shared') void refreshBalances();
      });
      if (service === 'ai' && ready.has('ai') && !busy.has(apiCards)) await refreshApi();
      output.textContent = result.text;
      output.hidden = false;
      announce('Prompt completed.');
    });
  });

  async function init() {
    const result = await readResponse(await fetch('/api/v1/auth/me'));
    user = result.user;
    if (!user?.id || !['admin', 'user'].includes(user.role))
      throw new Error('Sign in from your account page to manage integrations.');
    get('integration-session').textContent = user.email;
    get('integration-today').hidden = admin();
    get('billing-description').textContent =
      user.role === 'admin'
        ? 'Configure shared providers and set the total daily request cap for each one.'
        : 'Connect providers billed to you, or choose a shared connection for a prompt.';
    get('integration-controls').hidden = false;
    const spending = admin() ? sharedCapForm : automationForm;
    spending.closest('section').hidden = false;
    if (admin()) {
      sharedCapForm.before(get('spending-summary'));
      get('spending-link').href = '#ai-shared-cap';
      document.querySelectorAll('[data-member]').forEach((link) => {
        link.hidden = true;
      });
    }
    refreshApi = monitor('ai', 'AI providers', apiCards, loadApi);
    refreshAutomation = monitor('spending', 'AI spending', spending, loadAutomation);
    // Content above a deep link changes height as each independent check finishes.
    const destination = ['#bookings', '#calendars'].includes(location.hash) ? location.hash.slice(1) : '';
    function alignDestination() {
      const target = get(destination);
      if (target && document.activeElement === target) target.scrollIntoView?.();
    }
    void refreshApi().then(alignDestination);
    void refreshAutomation().then(alignDestination);
    if (!admin()) {
      get('cli-connections').hidden = false;
      refreshCli = monitor('cli', 'CLI tools', cliCards, loadCli);
      void refreshCli().then(alignDestination);
      if (typeof window.initCalendar === 'function') await window.initCalendar(user);
      alignDestination();
    }
  }

  void init().catch((error) => {
    get('integration-session').textContent = '';
    announce(error.message, true);
  });
})();
