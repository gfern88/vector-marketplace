// Included inside the Linux inventory closure. Keep the agenda derived from workspace data.
(() => {
  const australia = (args) => nativeCall('australia', args);
  const inventory = () => window.openDashboardView('Stock');
  const calendar = () => location.assign('/account/integrations.html#bookings');
  const review = (row) =>
    JSON.stringify([row.offer, row.resale, row.costs || 0, row.costKnown !== false, row.travel]);
  const methods = {
    petrol: 'Petrol',
    diesel: 'Diesel',
    'ev-home': 'EV charging',
    'ev-public': 'EV charging',
    delivery: 'Delivery',
  };

  function editItem(row, photo) {
    inventory();
    // Reuse the complete editor including the native description and sale controls.
    const edit = document.querySelector('[data-stock-edit="' + row.id + '"]');
    if (edit) edit.click();
    else openStockEdit(row);
    document.querySelector(photo ? '#inv-edit-photo' : '#inv-edit input[name="offer"]')?.focus();
  }

  function costTask(row) {
    const purchaseKnown = row.costKnown !== false && Number.isFinite(row.offer);
    const saleKnown = row.resale > 0 && Number.isFinite(row.resale);
    const share = row.travel?.shareCents;
    const complete = purchaseKnown && saleKnown && Number.isSafeInteger(share);
    if (complete && row.costReview === review(row)) return;
    const profile = row.travel?.profile;
    let label = methods[profile?.method] || 'Travel';
    if (Number.isFinite(profile?.outboundMetres) && Number.isFinite(profile.returnMetres)) {
      const km = (profile.outboundMetres + profile.returnMetres) / 1000;
      label += ' · ' + km.toLocaleString('en-AU') + ' km return';
    }
    if (row.travel?.tripCents > share) label += ' · share';
    const prices = [
      ['Expected sale', saleKnown ? money(row.resale) : 'Unknown'],
      ['Purchase', purchaseKnown ? money(row.offer) : 'Unknown'],
    ];
    if (row.costs) prices.push(['Other costs', money(row.costs)]);
    prices.push([label, Number.isSafeInteger(share) ? money(share / 100) : 'Not recorded']);
    const net = complete ? Math.round((row.resale - row.offer - (row.costs || 0)) * 100) - share : null;
    const estimate = row.travel?.kind !== 'actual';
    const travel = () => window.openAustralia(australia, { rowId: row.id });
    const edit = () => editItem(row);
    const task = {
      row,
      title: profile?.method === 'delivery' ? 'Review delivery costs' : 'Review pickup costs',
      prices,
      net,
      action: 'Calculate travel',
      run: travel,
      edit,
    };
    if (!purchaseKnown || !saleKnown) {
      task.action = 'Edit item prices';
      task.run = edit;
      task.edit = null;
    } else if (complete) {
      task.action =
        row.travel.kind === 'quote' ? 'Confirm quote' : estimate ? 'Confirm estimate' : 'Confirm costs';
      task.edit = travel;
      task.run = () => {
        // Acknowledging the current estimate never turns it into a recorded expense.
        row.costReview = review(row);
        saveSoon();
        return true;
      };
    }
    return task;
  }

  function agenda(pickups, records) {
    const tasks = [];
    for (const row of stockRows()) {
      if (row.view !== 'Stock' || row.qty !== 1 || row.failedTripGroup) continue;
      const task = costTask(row);
      if (task) tasks.push(task);
      if (
        row.travel?.kind === 'estimate' &&
        row.travel.profile?.method !== 'delivery' &&
        !row.pickupPlan &&
        !records.some((record) => record.itemId === row.id)
      ) {
        tasks.push({ row, pickup: true, title: 'Set a pickup time' });
      }
    }
    if (pickups) return tasks;
    for (const item of attentionItems()) {
      for (const issue of item.issues) {
        const photo = issue.title === 'Needs photo';
        tasks.push({
          row: item.r,
          name: item.name,
          title: photo ? 'Add listing photos' : issue.title,
          detail: photo ? 'Add an original JPG, PNG or WebP under 5 MB.' : issue.detail,
          action: issue.edit ? issue.action : 'Review issue',
          run: () => {
            if (issue.edit && item.r) return editItem(item.r, photo);
            inventory();
            openAttention();
          },
        });
      }
    }
    return tasks;
  }

  function picture(task) {
    const src = task.row && photos[task.row.photo];
    if (typeof src === 'string' && /^data:image\/(jpeg|png|webp);base64,/i.test(src))
      return '<img class="day-photo" alt="" src="' + esc(src) + '">';
    return '<span class="day-photo day-missing">' + window.dayIcon('image') + 'No saved photo</span>';
  }

  function caption(task) {
    const name = task.row?.name || task.name || 'Inventory item';
    return esc(
      [name, task.row?.location || (task.row?.view === 'Stock' ? 'In stock' : '')]
        .filter(Boolean)
        .join(' · '),
    );
  }

  function details(task) {
    if (!task.prices) return '<p class="day-help">' + esc(task.detail || '') + '</p>';
    const prices = task.prices
      .map(([title, value]) => '<div><dt>' + esc(title) + '</dt><dd>' + esc(value) + '</dd></div>')
      .join('');
    return (
      '<dl>' +
      prices +
      '<div class="day-total' +
      (task.net < 0 ? ' day-loss' : '') +
      '"><dt>Estimated profit</dt><dd>' +
      (task.net == null ? 'Unknown' : esc(money(task.net / 100))) +
      '</dd></div></dl>'
    );
  }

  // Match the workspace's local wall clock even when the browser is in a different zone.
  function wallClock(zone) {
    const format = new Intl.DateTimeFormat('en-AU', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    return (ms) => {
      const { year, month, day, hour, minute } = Object.fromEntries(
        format.formatToParts(ms).map((p) => [p.type, p.value]),
      );
      return year + '-' + month + '-' + day + 'T' + hour + ':' + minute;
    };
  }

  function futureInstant(local, wall) {
    const utc = Date.parse(local + ':00Z');
    if (!Number.isFinite(utc)) throw Error('Choose a valid pickup time.');
    // Probe offsets on either side of a transition, including half-hour changes on Lord Howe.
    const possible = new Set();
    for (const probe of [utc - 86400000, utc, utc + 86400000]) {
      const candidate = utc + probe - Date.parse(wall(probe) + ':00Z');
      if (wall(candidate) === local) possible.add(candidate);
    }
    if (possible.size !== 1)
      throw Error('That time is skipped or repeated by daylight saving. Choose another time.');
    const [instant] = possible;
    if (instant <= Date.now()) throw Error('Choose a future pickup time.');
    return new Date(instant).toISOString();
  }

  function planTime(plan) {
    if (plan.state === 'declined') return 'No pickup needed';
    if (plan.state === 'collected') return 'Collected';
    try {
      return (
        new Intl.DateTimeFormat('en-AU', {
          dateStyle: 'medium',
          timeStyle: 'short',
          timeZone: plan.zone,
        }).format(new Date(plan.at)) +
        ' · ' +
        plan.zone
      );
    } catch {
      return 'Review pickup time';
    }
  }

  function pickupForm(host, row, zonePromise, change, cancel) {
    host.innerHTML = `<form class="day-plan-form">
      <label>Pickup time · <span>Loading time zone…</span>
        <input name="pickupTime" type="datetime-local" required disabled>
      </label>
      <p>Saved in this workspace only. No seller contact or calendar event.</p>
      <p role="alert"></p>
      <button type="submit" class="day-primary" disabled>Save pickup time</button>
      <button type="button" class="day-edit">${cancel ? 'Cancel' : 'No pickup needed'}</button>
    </form>`;
    const form = host.querySelector('form');
    const input = form.elements.pickupTime;
    const error = form.querySelector('[role=alert]');
    form.querySelector('.day-edit').onclick = cancel || (() => change(row, { state: 'declined' }));
    zonePromise.then((zone) => {
      if (!form.isConnected) return;
      const label = form.querySelector('label span');
      label.textContent = zone || 'Set your time zone';
      if (!zone) {
        error.textContent = 'Select your location above and save a time zone to plan a pickup.';
        return;
      }
      const wall = wallClock(zone);
      const saved = Date.parse(row.pickupPlan?.at);
      if (Number.isFinite(saved)) input.value = wall(saved);
      input.disabled = form.querySelector('[type=submit]').disabled = false;
      form.onsubmit = (e) => {
        e.preventDefault();
        try {
          const at = futureInstant(input.value, wall);
          change(row, { state: 'planned', at, zone });
        } catch (err) {
          error.textContent = err.message;
        }
      };
    });
  }

  function pickupList(host, plans, records, zonePromise, change) {
    if (plans.length) {
      host.innerHTML = '<h2>Local pickup plans</h2>';
      for (const row of plans) {
        const article = document.createElement('article');
        host.append(article);
        const plan = row.pickupPlan;
        const draw = () => {
          article.innerHTML = `<h3>${caption({ row })}</h3><p>${esc(planTime(plan))}</p><div></div>`;
          const actions = article.querySelector('div');
          const add = (label, run) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.className = 'day-edit';
            button.onclick = run;
            actions.append(button);
          };
          if (plan.state === 'planned') {
            add('Edit time', () => pickupForm(actions, row, zonePromise, change, draw));
            add('Clear time', () => change(row, null));
            add('Mark collected', () => change(row, { state: 'collected' }));
          } else add('Reopen', () => change(row, null));
        };
        draw();
      }
    }
    if (records.length) {
      host.insertAdjacentHTML('beforeend', '<h2>Saved pickup agreements</h2>');
      for (const record of records) {
        const info = [
          record.side === 'Buying' ? 'You collect' : 'Buyer collects',
          record.state,
          record.timeText,
          record.location,
        ]
          .filter(Boolean)
          .join(' · ');
        host.insertAdjacentHTML(
          'beforeend',
          '<article><h3>' + esc(record.name) + '</h3><p>' + esc(info) + '</p></article>',
        );
      }
    }
  }

  async function refreshArea(button) {
    try {
      const status = await australia({ action: 'status' });
      const place = status.settings?.manual || status.place;
      if (button.isConnected && place)
        button.querySelector('span').textContent = [place.name, place.state].filter(Boolean).join(' ');
      if (status.settings?.timezone) {
        new Intl.DateTimeFormat('en-AU', { timeZone: status.settings.timezone });
        return status.settings.timezone;
      }
    } catch {
      // The location button remains available to retry and see the settings error.
    }
  }
  window.renderToday = (container, filter) => {
    const pickups = filter === 'Pickups';
    const records = typeof activePickups === 'function' ? activePickups() : [];
    const plans = pickups ? stockRows().filter((row) => row.view === 'Stock' && row.pickupPlan) : [];
    const tasks = agenda(pickups, records);
    const count = tasks.length;
    const summary = pickups
      ? count + (count === 1 ? ' pickup task' : ' pickup tasks')
      : count === 1
        ? '1 thing needs your attention'
        : count + ' things need your attention';
    container.innerHTML = `<section class="day-agenda">
      <div class="day-heading"><h1 tabindex="-1">${pickups ? 'Pickups' : 'Today'}</h1>
      <button class="day-area" type="button">${window.dayIcon('map-pin')}<span>Set location</span></button></div>
      <p role="status">${count ? summary : 'You’re all caught up.'}</p>
      ${pickups && window.VECTOR_PLATFORM ? '<button type="button" class="day-calendar">' + window.dayIcon('calendar-blank') + 'Manage pickup bookings</button>' : ''}
      <div class="day-content"></div><div class="day-plans"></div></section>`;
    const area = container.querySelector('.day-area');
    area.onclick = () => window.openAustralia(australia);
    const zonePromise = refreshArea(area);
    function change(row, plan) {
      if (plan) row.pickupPlan = plan;
      else delete row.pickupPlan;
      saveSoon();
      window.renderToday(container, filter);
      container.querySelector('h1').focus();
    }
    if (pickups) pickupList(container.querySelector('.day-plans'), plans, records, zonePromise, change);
    const booking = container.querySelector('.day-calendar');
    if (booking) booking.onclick = calendar;
    const body = container.querySelector('.day-content');
    if (!count && pickups && (plans.length || records.length)) return;
    if (!count) {
      body.innerHTML = `<div class="day-empty">${window.dayIcon('check-circle')}
        <h2>${pickups ? 'No pending pickups' : 'No pending tasks'}</h2>
        <p>${pickups ? 'Use Travel & profit on an inventory item to record its trip.' : 'Add inventory or update your items to track costs and photos here.'}</p>
        <button class="day-primary" type="button">Open inventory</button></div>`;
      body.querySelector('button').onclick = inventory;
      return;
    }

    function show(task) {
      const rest = tasks.filter((other) => other !== task);
      body.innerHTML =
        `<div class="day-next">${window.dayIcon('circle')}Next up</div>
        <section class="day-hero">${picture(task)}
          <div><h2 tabindex="-1">${esc(task.title)}</h2><p>${caption(task)}</p>
          ${
            task.pickup
              ? '<div class="day-editor"></div>'
              : `
          ${details(task)}
          <div class="day-actions"><button type="button" class="day-primary">${esc(task.action)}</button>
          ${task.edit ? '<button type="button" class="day-edit">Edit</button>' : ''}</div>`
          }</div>
        </section>` +
        rest
          .map(
            (other) => `<button class="day-row" type="button">${picture(other)}
          <span><strong>${esc(other.title)}</strong><span>${caption(other)}</span></span>
          ${window.dayIcon('caret-right')}</button>`,
          )
          .join('');
      if (task.pickup) pickupForm(body.querySelector('.day-editor'), task.row, zonePromise, change);
      else
        body.querySelector('.day-primary').onclick = () => {
          if (task.run() === true) {
            window.renderToday(container, filter);
            container.querySelector('h1').focus();
          }
        };
      if (task.edit) body.querySelector('.day-edit').onclick = task.edit;
      body.querySelectorAll('.day-row').forEach((button, i) => {
        button.onclick = () => {
          show(rest[i]);
          body.querySelector('h2').focus();
          body.scrollIntoView({ block: 'start' });
        };
      });
    }
    show(tasks[0]);
  };
})();
