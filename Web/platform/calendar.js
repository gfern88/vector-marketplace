(() => {
  const labels = { google: 'Google Calendar', microsoft: 'Microsoft Outlook' };
  function instant(local, zone) {
    const shape = local.match(/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/);
    if (!shape) throw Error('Enter a pickup time.');
    const [, year, month, day, hour, minute] = shape.map(Number);
    const base = Date.UTC(year, month - 1, day, hour, minute);
    const clock = new Intl.DateTimeFormat('en-AU', {
      timeZone: zone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    });
    const wall = (ms) => {
      const v = Object.fromEntries(clock.formatToParts(ms).map((p) => [p.type, Number(p.value)]));
      return Date.UTC(v.year, v.month - 1, v.day, v.hour, v.minute);
    };
    // Try offsets on both sides of a daylight-saving change. Reject gaps and folds.
    const candidates = new Set(
      [-86400000, 0, 86400000]
        .map((d) => base + (base + d - wall(base + d)))
        .filter((ms) => wall(ms) === base),
    );
    if (candidates.size !== 1)
      throw Error('This time is skipped or repeated by daylight saving. Choose another time.');
    return new Date([...candidates][0]).toISOString();
  }
  async function send(id, args, bridge = false) {
    const response = await fetch(bridge ? '/api/v1/bridge' : '/api/v1/connections/calendar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Vector-Workspace': id },
      body: JSON.stringify(bridge ? { id: 'zone', method: 'australia', args } : args),
    });
    if (!response.ok)
      throw Error('Unable to verify availability. Check your account and reconnect the calendar.');
    return response.json();
  }
  const callback = location.pathname.match(/^\/account\/(google|microsoft)\.html$/);
  if (callback) {
    const params = new URLSearchParams(location.search);
    history.replaceState(null, '', location.pathname);
    (async () => {
      const { user } = await (await fetch('/api/v1/auth/me')).json();
      await send(user.id, {
        action: 'callback',
        provider: callback[1],
        code: params.get('code'),
        state: params.get('state'),
      });
      location.replace('/account/integrations.html#calendars');
    })().catch(
      () =>
        (document.querySelector('p').textContent =
          'Calendar connection failed or was cancelled. Sign in and try again.'),
    );
    return;
  }
  window.initCalendar = async (user) => {
    const root = document.getElementById('calendars');
    root.hidden = false;
    root.className = 'integration-section integration-panel';
    root.innerHTML = `<h2>Pickup availability</h2><p>Check the primary calendars you connect. This read-only check includes both travel buffers and never books an event.</p><div class="integration-actions" data-buttons></div>
 <p data-zone></p><form class="integration-form"><div class="integration-grid">
 <label>Pickup starts<input type="datetime-local" name="start" required></label>
 <label>Pickup ends<input type="datetime-local" name="end" required></label>
 <label>Travel before (min)<input type="number" name="before" min="0" max="1440" required></label>
 <label>Travel after (min)<input type="number" name="after" min="0" max="1440" required></label></div>
 <div class="integration-actions"><button disabled>Check availability</button></div></form><p role="status"></p>`;
    const form = root.querySelector('form'),
      status = root.querySelector('[role=status]'),
      buttons = root.querySelector('[data-buttons]');
    const call = (args) => send(user.id, args);
    let version = 0,
      zone;
    const invalidate = () => {
      version++;
      status.textContent = '';
    };
    form.oninput = invalidate;
    async function refresh() {
      invalidate();
      const [{ providers }, { value }] = await Promise.all([
        call({ action: 'status' }),
        send(user.id, { action: 'status' }, true),
      ]);
      zone = value.settings.timezone;
      root.querySelector('[data-zone]').textContent = zone
        ? 'All times in ' + zone
        : 'Save your time zone in Location & costs first.';
      buttons.replaceChildren();
      for (const item of providers) {
        const button = document.createElement('button');
        button.textContent =
          (item.connected ? 'Disconnect ' : 'Connect ') +
          labels[item.provider] +
          (!item.configured && !item.connected ? ' · Host setup required' : '');
        button.disabled = !item.configured && !item.connected;
        button.onclick = async () => {
          invalidate();
          button.disabled = true;
          try {
            const result = await call({
              action: item.connected ? 'disconnect' : 'connect',
              provider: item.provider,
            });
            if (item.connected) await refresh();
            else location.assign(result.authorizationUrl);
          } catch (e) {
            status.textContent = e.message;
            button.disabled = false;
          }
        };
        buttons.append(button);
      }
      form.querySelector('button').disabled = !zone || !providers.some((p) => p.connected);
    }
    form.onsubmit = async (event) => {
      event.preventDefault();
      const current = ++version;
      status.textContent = 'Checking calendars…';
      try {
        const f = form.elements;
        const result = await call({
          action: 'availability',
          start: instant(f.start.value, zone),
          end: instant(f.end.value, zone),
          travelBeforeMinutes: Number(f.before.value),
          travelAfterMinutes: Number(f.after.value),
        });
        if (current !== version) return;
        status.textContent = result.available
          ? 'Free on all connected calendars for this pickup and travel.'
          : result.providers.length
            ? 'Busy or uncertain. Choose another time or review your calendars.'
            : 'Connect a calendar first.';
      } catch (e) {
        if (current === version) status.textContent = e.message;
      }
    };
    await refresh();
  };
})();
