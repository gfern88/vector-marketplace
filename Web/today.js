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

  function costTask(row, includeReviewed = false) {
    const purchaseKnown = row.costKnown !== false && Number.isFinite(row.offer);
    const saleKnown = row.resale > 0 && Number.isFinite(row.resale);
    const share = row.travel?.shareCents;
    const complete = purchaseKnown && saleKnown && Number.isSafeInteger(share);
    if (!includeReviewed && complete && row.costReview === review(row)) return;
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

  // Scenarios stay in memory, separate from the saved workspace and seller-facing prices.
  const drafts = new WeakMap();
  const dollars = (cents) => money(cents / 100);
  const profit = ([sale, purchase, travel, other]) => sale - purchase - travel - other;

  function mountEstimate(host, task, redraw) {
    const { row } = task;
    const travel = row.travel;
    const saved = [Math.round(row.resale * 100), Math.round(row.offer * 100),
      travel.shareCents, Math.round((row.costs || 0) * 100)];
    const version = review(row);
    const draft = drafts.get(row);
    const values = draft?.version === version ? draft.values : saved.slice();
    const delivery = travel.profile?.method === 'delivery';
    const shared = travel.tripCents !== travel.shareCents ||
      (travel.group && rows.some((other) => other !== row && other.travel?.group === travel.group));
    const manual = travel.kind === 'estimate' && travel.profile && !shared &&
      !(delivery && (travel.profile.handover?.enabled || travel.profile.fee?.quote != null ||
        travel.profile.fee?.actual != null));
    const labels = ['Expected sale price', 'Purchase price', delivery ? 'Delivery costs' : 'Travel costs', 'Other costs'];
    const defaults = [65000, 50000, 10000, 10000];
    host.innerHTML = `
      <div class="deal-summary">
        <div class="deal-line"><span class="deal-label">Estimated profit</span><output aria-live="polite"></output></div>
        <p data-delta></p>
        <div class="deal-bar" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
        <p data-break></p>
      </div>
      ${labels.map((label, k) => `
        <label class="deal-field">
          <span class="deal-line"><span>${label}</span><b></b></span>
          <input type="range" min="0" max="${Math.max(defaults[k], saved[k], values[k])}" step="1"
            aria-label="${label} in AUD">
          <input type="number" required min="${k === 0 ? '0.01' : '0'}" max="999999999.99"
            step="0.01" inputmode="decimal" aria-label="Exact ${label.toLowerCase()} in AUD" hidden>
        </label>`).join('')}
      <p class="deal-warning" role="alert"></p>
      <div class="day-actions">
        <button class="day-primary" type="button"></button>
        <button class="day-edit" type="button" data-exact>Edit costs</button>
      </div>
      <div class="deal-tools">
        <button type="button" data-reset>Reset changes</button>
        <button type="button" data-save>Save estimate</button>
      </div>
      <div class="deal-tools"><button class="deal-travel" type="button"></button></div>`;
    const get = (selector) => host.querySelector(selector);
    const fields = [...host.querySelectorAll('.deal-field')];
    const sliders = fields.map((field) => field.querySelector('[type=range]'));
    const inputs = fields.map((field) => field.querySelector('[type=number]'));
    const confirm = get('.day-primary');
    const edit = get('[data-exact]');
    const save = get('[data-save]');
    const reset = get('[data-reset]');
    const warning = get('.deal-warning');
    const calculator = get('.deal-travel');
    calculator.textContent = 'Travel & profit';
    const source = document.createElement('span');
    source.className = 'deal-source';
    source.textContent = task.prices.at(-1)[0] + ' · ' + travel.kind;
    calculator.before(source);
    calculator.onclick = task.edit;
    let exact = false;

    function update() {
      const invalid = exact && inputs.some((input) => !input.validity.valid);
      const dirty = values.some((v, k) => v !== saved[k]);
      const net = profit(values);
      const delta = net - profit(saved);
      const badge = host.closest('.day-content').querySelector('.day-row[aria-pressed=true] span span');
      if (badge) badge.textContent = task.title + (dirty ? ' · Draft' : '');
      if (dirty) drafts.set(row, { values, version });
      else drafts.delete(row);
      values.forEach((value, k) => {
        const slider = sliders[k];
        slider.max = Math.max(defaults[k], saved[k], Number(slider.max), value);
        slider.value = value;
        slider.setAttribute('aria-valuetext', dollars(value));
        fields[k].querySelector('b').textContent = dollars(value);
        fields[k].querySelector('b').hidden = exact;
        if (!exact) inputs[k].value = (value / 100).toFixed(2);
      });
      get('output').textContent = invalid ? '—' : dollars(net);
      get('output').classList.toggle('day-loss', net < 0);
      get('[data-delta]').textContent = invalid ? 'Check the amounts below' : !dirty ? 'Saved estimate' :
        delta ? dollars(Math.abs(delta)) + (delta > 0 ? ' more profit' : ' less profit') : 'Profit unchanged';
      get('[data-break]').textContent = invalid ? '' : 'Break-even price ' + dollars(values[0] - net) +
        (net < 0 ? ' · Loss of ' + dollars(-net) : '');
      const parts = [...values.slice(1), Math.max(0, net)];
      host.querySelectorAll('.deal-bar i').forEach((el, k) => {
        el.hidden = invalid || !parts[k];
        el.style.flexGrow = parts[k];
      });
      const protectedTrip = !manual && values[2] !== saved[2];
      warning.textContent = invalid ? 'Enter amounts in AUD with up to two decimal places. Sale price must be positive.' :
        !values[0] ? 'Enter a sale price above zero to save.' :
        protectedTrip ? 'Preview only. Reset travel to ' + dollars(saved[2]) +
          ' or use Travel & profit to change this trip.' : '';
      confirm.disabled = save.disabled = !!warning.textContent;
      confirm.textContent = dirty ? 'Save & continue' : task.action;
      save.hidden = !dirty;
      reset.hidden = !dirty && !invalid;
      if (protectedTrip) {
        const restore = document.createElement('button');
        restore.type = 'button';
        restore.textContent = 'Reset travel';
        restore.onclick = () => {
          values[2] = saved[2];
          inputs[2].value = (values[2] / 100).toFixed(2);
          update();
          (exact ? inputs : sliders)[2].focus();
        };
        warning.append(' ', restore);
      }
    }
    sliders.forEach((slider, k) => {
      slider.oninput = () => {
        values[k] = slider.valueAsNumber;
        update();
      };
      inputs[k].oninput = () => {
        if (inputs[k].validity.valid) values[k] = Math.round(inputs[k].valueAsNumber * 100);
        update();
      };
    });
    function mode(active) {
      exact = active;
      edit.textContent = active ? 'Use sliders' : 'Edit costs';
      sliders.forEach((slider, k) => {
        slider.hidden = active;
        inputs[k].hidden = !active;
      });
      update();
    }
    edit.onclick = () => {
      mode(!exact);
      (exact ? inputs : sliders)[0].focus();
    };
    reset.onclick = () => {
      values.splice(0, values.length, ...saved);
      mode(false);
      confirm.focus();
    };
    function commit(complete) {
      if (confirm.disabled) return;
      if (version !== review(row) || !rows.includes(row) || row.qty !== 1 || row.view !== 'Stock') {
        warning.textContent = 'Inventory changed. Reopen this review before saving.';
        return;
      }
      if (values[2] !== saved[2]) {
        // A manual estimate never replaces an actual cost or one leg of a shared trip.
        const profile = { ...travel.profile, [delivery ? 'fee' : 'recorded']: { estimate: values[2] } };
        row.travel = { ...travel, profile, shareCents: values[2], tripCents: values[2] };
      }
      if (values[0] !== saved[0]) row.resale = values[0] / 100;
      if (values[1] !== saved[1]) row.offer = values[1] / 100;
      if (values[3] !== saved[3]) row.costs = values[3] / 100;
      drafts.delete(row);
      if (complete) row.costReview = review(row);
      else delete row.costReview;
      saveSoon();
      redraw(complete ? null : row);
    }
    confirm.onclick = () => commit(true);
    save.onclick = () => commit(false);
    mode(false);
  }

  function agenda(pickups, records, reviewed) {
    const tasks = [];
    for (const row of stockRows()) {
      if (row.view !== 'Stock' || row.qty !== 1 || row.failedTripGroup) continue;
      const task = costTask(row);
      if (task) tasks.push(task);
      else reviewed.push(row);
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

  // Keep Cards and Table intact. Review reuses their edit and travel handlers.
  const directory = { selected: null, filter: 'All items', detail: false };
  const renderStock = renderInventory;
  renderInventory = function () {
    renderStock();
    if (settings || view !== 'Stock') return;
    const bar = document.querySelector('#inv-cards')?.parentElement;
    if (!bar) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mp-small-button';
    button.id = 'inv-review';
    button.textContent = 'Review';
    button.setAttribute('aria-pressed', String(inventoryMode === 'review'));
    button.onclick = () => {
      inventoryMode = 'review';
      directory.detail = false;
      render();
      document.querySelector('#inv-review')?.focus();
    };
    bar.prepend(button);
    if (inventoryMode !== 'review') return;
    const root = document.querySelector('#mp-business');
    const cards = root.querySelector('.inv-cards');
    const stock = stockRows();
    if (!cards || !stock.length) return;
    const entries = new Map([...cards.querySelectorAll('.inv-card')].map((card) =>
      [Number(card.querySelector('[data-stock-edit]').dataset.stockEdit), card]));
    root.querySelector('.inv-bulk')?.remove();
    const container = document.createElement('div');
    container.className = 'stock-review';
    cards.replaceWith(container);
    container.innerHTML = `<section>
        <label>Show <select aria-label="Review status"><option>All items</option>
          <option>Pending</option><option>Reviewed</option></select></label>
        <div class="review-list"></div><p class="review-total" role="status"></p>
      </section><aside></aside>`;
    const filter = container.querySelector('select');
    const list = container.querySelector('.review-list');
    const panel = container.querySelector('aside');
    const total = container.querySelector('.review-total');
    filter.value = directory.filter;
    const eligible = row => row.view === 'Stock' && row.qty === 1 && !row.failedTripGroup;
    const status = row => !eligible(row) ? 'Inventory' : row.costReview === review(row) ? 'Reviewed' : 'Pending';
    const net = row => eligible(row) && row.costKnown !== false && Number.isFinite(row.offer) &&
      row.resale > 0 && Number.isSafeInteger(row.travel?.shareCents)
        ? profit([Math.round(row.resale * 100), Math.round(row.offer * 100), row.travel.shareCents,
          Math.round((row.costs || 0) * 100)]) : null;

    function showDetail(row, focus) {
      directory.selected = row.id;
      for (const entry of list.children)
        entry.setAttribute('aria-pressed', String(Number(entry.dataset.item) === row.id));
      container.classList.toggle('show-detail', directory.detail);
      const card = entries.get(row.id);
      card.querySelector('.inventory-breakdown')?.setAttribute('open', '');
      panel.innerHTML = '<button class="review-back" type="button">Back to inventory</button>';
      panel.append(card);
      panel.querySelector('.review-back').onclick = () => {
        directory.detail = false;
        container.classList.remove('show-detail');
        list.querySelector('[aria-pressed=true]')?.focus();
      };
      if (eligible(row)) {
        const task = costTask(row);
        const controls = document.createElement('div');
        controls.className = 'review-actions';
        const add = (label, action, parent = controls) => {
          const control = document.createElement('button');
          control.type = 'button';
          control.textContent = label;
          control.onclick = action;
          parent.append(control);
        };
        if (net(row) != null) {
          add('Test prices', () => window.openDashboardView('Today', true, row));
          add(task ? task.action : 'Reopen review', () => {
            if (task) task.run();
            else {
              delete row.costReview;
              saveSoon();
            }
            draw();
            (panel.querySelector('.review-actions button') || filter).focus();
          });
        }
        panel.append(controls);
        const agreement = typeof activePickups === 'function' && activePickups().some(rec => rec.itemId === row.id);
        const plan = document.createElement('div');
        plan.className = 'review-plan';
        const info = document.createElement('p');
        info.textContent = agreement ? 'Saved pickup agreement' :
          row.pickupPlan ? planTime(row.pickupPlan) : 'No local pickup time saved';
        if (agreement || row.pickupPlan || row.travel?.profile?.method !== 'delivery') {
          panel.append(plan);
          plan.append(info);
          if (agreement || row.pickupPlan) {
            add('View pickups', () => window.openDashboardView('Pickups'), plan);
          }
          if (!agreement && (!row.pickupPlan || row.pickupPlan.state === 'planned')) {
            add(row.pickupPlan ? 'Edit pickup time' : 'Set pickup time', () => {
              const zone = australia({ action: 'status' }).then(data => data.settings?.timezone).catch(() => null);
              pickupForm(plan, row, zone, (item, next) => {
                item.pickupPlan = next;
                saveSoon();
                showDetail(item, true);
              }, () => showDetail(row, true));
              plan.querySelector('input').scrollIntoView({ block: 'nearest' });
            }, plan);
          }
        }
      }
      if (focus) {
        panel.tabIndex = -1;
        panel.focus();
        panel.scrollIntoView({ block: 'nearest' });
      }
    }
    function draw() {
      list.replaceChildren();
      const shown = stock.filter(row => directory.filter === 'All items' || status(row) === directory.filter);
      let sum = 0, known = 0;
      for (const row of shown) {
        const entry = document.createElement('button');
        entry.type = 'button';
        entry.dataset.item = row.id;
        const value = net(row);
        if (value !== null) {
          sum += value;
          known++;
        }
        entry.innerHTML = `${picture({row})}<span>${esc(row.name)}<small>${esc([row.location, status(row)].filter(Boolean).join(' · '))}</small></span>
          <span>${value == null ? '—' : dollars(value)}<small>Est. profit</small></span>`;
        entry.onclick = () => {
          directory.detail = true;
          showDetail(row, true);
        };
        list.append(entry);
      }
      total.textContent = shown.length ? shown.length + ' shown · Estimated profit ' +
        (known ? dollars(sum) : 'unknown') + (known < shown.length ? ' · ' + (shown.length - known) + ' excluded' : '') :
        'No matching items. Choose another filter.';
      panel.hidden = !shown.length;
      if (shown.length) showDetail(shown.find(row => row.id === directory.selected) || shown[0], false);
      else {
        panel.replaceChildren();
        directory.detail = false;
        container.classList.remove('show-detail');
      }
    }
    filter.onchange = () => {
      directory.detail = false;
      directory.filter = filter.value;
      draw();
    };
    draw();
  };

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
  window.renderToday = (container, filter, preferred) => {
    const pickups = filter === 'Pickups';
    const records = typeof activePickups === 'function' ? activePickups() : [];
    const plans = pickups ? stockRows().filter((row) => row.view === 'Stock' && row.pickupPlan) : [];
    const reviewed = [];
    const tasks = agenda(pickups, records, reviewed);
    // Test a reviewed item's price without reopening it until the user saves an edit.
    if (preferred && reviewed.includes(preferred)) {
      reviewed.splice(reviewed.indexOf(preferred), 1);
      tasks.unshift(costTask(preferred, true));
    }
    const count = tasks.length;
    const summary = count ? count + (pickups ? ' pickup task' : ' task') + (count === 1 ? '' : 's') +
      ' to review' : 'You’re all caught up.';
    container.innerHTML = `<section class="day-agenda">
      <div class="day-heading"><h1 tabindex="-1">${pickups ? 'Pickups' : 'Today'}</h1>
        <button class="day-area" type="button">${window.dayIcon('map-pin')}<span>Set location</span></button>
        <span class="day-count" role="status">${summary}</span></div>
      ${pickups && window.VECTOR_PLATFORM ? '<button type="button" class="day-calendar">' + window.dayIcon('calendar-blank') + 'Manage pickup bookings</button>' : ''}
      <div class="day-content"></div><div class="day-plans"></div>
      ${!pickups && reviewed.length ? `<details class="day-reviewed"><summary>Reviewed estimates (${reviewed.length})</summary>
        ${reviewed.map((row) => `<button class="day-edit" type="button">Reopen review · ${esc(row.name)}</button>`).join('')}
      </details>` : ''}</section>`;
    function redraw(row) {
      window.renderToday(container, filter, row);
      container.querySelector('h1').focus();
      window.scrollTo(0, 0);
    }
    container.querySelectorAll('.day-reviewed button').forEach((button, index) => {
      button.onclick = () => {
        delete reviewed[index].costReview;
        saveSoon();
        redraw(reviewed[index]);
      };
    });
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
      const deal = task.net != null;
      const name = task.row?.name || task.name || 'Inventory item';
      const location = task.row?.location;
      body.innerHTML = `<section class="day-hero">
        <article>${picture(task)}
          <h2 tabindex="-1">${esc(name)}</h2>
          <p>${esc([location, deal ? 'Review deal' : task.title].filter(Boolean).join(' · '))}</p>
        </article>
        <div class="day-editor">${task.pickup || deal ? '' : `
          <h3>${esc(task.title)}</h3>${details(task)}
          <div class="day-actions"><button type="button" class="day-primary">${esc(task.action)}</button>
          ${task.edit ? '<button type="button" class="day-edit">Edit item</button>' : ''}</div>`}
        </div></section>
        ${tasks.length > 1 ? `<h3>Up next</h3><div class="day-queue">${tasks.map((other) =>
          `<button class="day-row" type="button" aria-pressed="${other === task}">${picture(other)}
          <span><strong>${esc(other.row?.name || other.name || 'Inventory item')}</strong>
          <span>${esc(other.title)}${other.prices && drafts.has(other.row) ? ' · Draft' : ''}</span></span></button>`
        ).join('')}</div>` : ''}`;
      const editor = body.querySelector('.day-editor');
      if (deal) mountEstimate(editor, task, redraw);
      else if (task.pickup) pickupForm(editor, task.row, zonePromise, change);
      else {
        editor.querySelector('.day-primary').onclick = task.run;
        if (task.edit) editor.querySelector('.day-edit').onclick = task.edit;
      }
      body.querySelectorAll('.day-row').forEach((button, i) => {
        button.onclick = () => {
          show(tasks[i]);
          body.querySelector('h2').focus({ preventScroll: true });
          body.scrollIntoView({ block: 'start' });
        };
      });
    }
    show(tasks.find((task) => task.prices && task.row === preferred) || tasks[0]);
  };
})();
