(() => {
  'use strict';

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
  let user;
  let apiAvailable = [];
  let cliAvailable = {};

  const dollars = (value) => (value == null ? '' : (value / 100).toFixed(2));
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
      if ([...select.options].some((o) => o.value === current)) select.value = current;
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
        entry.cents == null ? '' : `A$${dollars(entry.cents)}`,
      ]
        .filter(Boolean)
        .join(' · ');
      list.append(item);
    }
    container.append(list);
  }
  async function refreshAutomation() {
    automationState = await command('ai', { action: 'automationStatus' });
    if (user.role === 'admin') {
      get('ai-shared-cap').hidden = false;
      sharedCapForm.elements.dailyCap.value = dollars(automationState.sharedDailyCapCents);
      return;
    }
    get('ai-automation').hidden = false;
    updateAutomationChoices();
    automationForm.elements.enabled.checked = !!automationState.enabled;
    automationForm.elements.fallbackEnabled.checked = !!automationState.fallbackEnabled;
    automationForm.elements.primary.value = choiceValue(automationState.primary);
    automationForm.elements.backup.value = choiceValue(automationState.backup);
    automationForm.elements.dailyCap.value = dollars(automationState.dailyCapCents);
    get('automation-spend').textContent =
      `Reserved today: A$${dollars(automationState.reservedTodayCents ?? 0)} · Shared daily cap: ${automationState.sharedDailyCapCents == null ? 'Not configured' : 'A$' + dollars(automationState.sharedDailyCapCents)} (UTC)`;
    renderActivity(automationState.activity);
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
      }),
    );
  }

  async function perform(form, action) {
    const controls = [...form.querySelectorAll('input, select, button, textarea')];
    const wasDisabled = controls.map((control) => control.disabled);
    controls.forEach((control) => {
      control.disabled = true;
    });
    announce('Working…');
    try {
      await action();
    } catch (error) {
      announce(error.message, true);
    } finally {
      controls.forEach((control, index) => {
        if (control.isConnected) control.disabled = wasDisabled[index];
      });
    }
  }

  function updateChoices() {
    const select = promptForm.elements.connection;
    const selected = select.value;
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
    for (const connection of apiAvailable) {
      const label = connection.source === 'shared' ? 'Shared billing' : 'Personal billing';
      add(`${apiProviders[connection.provider]} · ${label}`, 'ai', connection.provider, connection.source);
    }
    for (const [provider, label] of Object.entries(cliProviders)) {
      if (cliAvailable[provider]) add(`${label} · Workspace CLI`, 'cli', provider);
    }
    if (choices.has(selected)) select.value = selected;
    promptForm.querySelector('button[type="submit"]').disabled = choices.size === 0;
  }

  function makeApiCard(provider, source, connection, readOnly = false) {
    const card = get('api-card').content.firstElementChild.cloneNode(true);
    card.querySelector('h3').textContent = apiProviders[provider] + (readOnly ? ' · Shared' : '');
    const badge = card.querySelector('.integration-badge');
    badge.dataset.ready = String(Boolean(connection));
    badge.textContent = connection ? 'Configured' : 'Not connected';
    card.querySelector('.integration-details').textContent = connection
      ? `${connection.model} · ${connection.usedToday} of ${connection.dailyCap} requests used today (UTC)`
      : 'Add a model and credential to connect this provider.';
    const form = card.querySelector('form');
    if (readOnly) {
      form.remove();
      return card;
    }
    if (connection) {
      form.elements.model.value = connection.model;
      form.elements.dailyCap.value = connection.dailyCap;
      form.elements.maxRequestCost.value = dollars(connection.maxRequestCostCents);
    }
    form.addEventListener('submit', (event) => {
      event.preventDefault();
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
        await refreshApi();
        announce(`${apiProviders[provider]} connection saved.`);
      });
    });
    const remove = form.querySelector('[data-remove]');
    remove.hidden = !connection;
    remove.addEventListener('click', () => {
      void perform(form, async () => {
        await command('ai', { action: 'remove', provider, source });
        await refreshApi();
        announce(`${apiProviders[provider]} connection removed.`);
      });
    });
    return card;
  }

  async function refreshApi(redraw = true) {
    const result = await command('ai', { action: 'status' });
    apiAvailable = (result.connections || []).filter(
      (connection) =>
        Object.hasOwn(apiProviders, connection.provider) &&
        ['shared', 'personal'].includes(connection.source),
    );
    if (redraw) {
      const source = user.role === 'admin' ? 'shared' : 'personal';
      apiCards.replaceChildren(
        ...Object.keys(apiProviders).map((provider) =>
          makeApiCard(
            provider,
            source,
            apiAvailable.find(
              (connection) => connection.provider === provider && connection.source === source,
            ),
          ),
        ),
      );
      const readonly =
        source === 'personal' ? apiAvailable.filter((connection) => connection.source === 'shared') : [];
      sharedCards.hidden = readonly.length === 0;
      sharedCards.replaceChildren(
        ...readonly.map((connection) => makeApiCard(connection.provider, 'shared', connection, true)),
      );
    }
    updateChoices();
    updateAutomationChoices();
  }

  async function refreshCli() {
    cliAvailable = await command('cli', { action: 'status' });
    cliCards.replaceChildren(
      ...Object.entries(cliProviders).map(([provider, label]) => {
        const card = get('cli-card').content.firstElementChild.cloneNode(true);
        const badge = card.querySelector('.integration-badge');
        const connected = cliAvailable[provider] === true;
        card.querySelector('h3').textContent = label;
        badge.dataset.ready = String(connected);
        badge.textContent = connected ? 'Available' : 'Unavailable';
        const logout = card.querySelector('[data-logout]');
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
    updateChoices();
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
      const result = await command(service, { action: 'prompt', provider, source, prompt });
      if (service === 'ai') await refreshApi().catch(() => {});
      output.textContent = result.text;
      output.hidden = false;
      announce('Prompt completed.');
    });
  });

  async function init() {
    const result = await readResponse(await fetch('/api/v1/auth/me'));
    user = result.user;
    if (!user || !user.id) throw new Error('Sign in from your account page to manage integrations.');
    get('integration-session').textContent = user.email;
    get('billing-description').textContent =
      user.role === 'admin'
        ? 'Configure shared providers and set the total daily request cap for each one.'
        : 'Connect providers billed to you, or choose a shared connection for a prompt.';
    get('integration-controls').hidden = false;
    const loading = [refreshApi().then(refreshAutomation)];
    if (user.role !== 'admin') {
      get('cli-connections').hidden = false;
      loading.push(refreshCli());
      if (typeof window.initCalendar === 'function')
        loading.push(Promise.resolve().then(() => window.initCalendar(user)));
    }
    const results = await Promise.allSettled(loading);
    if (results.some((result) => result.status === 'rejected')) {
      announce('Some integration settings could not be loaded.', true);
    }
  }

  void init().catch((error) => {
    get('integration-session').textContent = '';
    announce(error.message, true);
  });
})();
