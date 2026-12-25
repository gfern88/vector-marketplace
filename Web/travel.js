// Injected inside the Linux dashboard closure; snapshots carry these item fields.
(() => {
  const api = (args) =>
    new Promise((resolve, reject) => {
      const id = 'travel-' + crypto.randomUUID();
      pendingNative.set(id, { resolve, reject });
      window.webkit.messageHandlers.vector.postMessage({ id, method: 'australia', args });
    });
  const existing = renderInventory;
  renderInventory = function () {
    existing();
    if (settings || view !== 'Stock') return;
    const inventory = document.querySelector('#mp-business');
    if (inventory && !stockRows().length) {
      const help = inventory.querySelector(':scope > p') || document.createElement('p');
      help.className = 'inventory-empty-help';
      help.textContent = 'Add an item to track its purchase cost, travel and estimated profit in AUD.';
      inventory.append(help);
    }
    document.querySelectorAll('[data-stock-edit]').forEach((button) => {
      const row = rows.find((r) => r.id === Number(button.dataset.stockEdit));
      if (!row || row.qty !== 1 || button.nextElementSibling?.classList.contains('trip-open')) return;
      const control = document.createElement('button');
      control.type = 'button';
      control.className = 'mp-small-button trip-open';
      control.textContent = 'Travel & profit';
      control.onclick = () => window.openAustralia(api, { rowId: row.id });
      button.after(control);
      if (button.closest('table')) return;
      {
        const acquisition = row.costKnown === false ? 'Unknown' : money(row.offer);
        const travel = row.travel
          ? row.travel.shareCents == null
            ? 'Unknown'
            : money(row.travel.shareCents / 100) + ' · ' + row.travel.kind
          : 'Not recorded';
        const net =
          row.costKnown === false || !(row.resale > 0) || !row.travel || row.travel.shareCents == null
            ? null
            : row.resale - row.offer - (row.costs || 0) - row.travel.shareCents / 100;
        const detail = document.createElement('dl');
        detail.className = 'inventory-costs';
        detail.setAttribute('aria-label', 'Item cost breakdown');
        for (const [label, value] of [
          ['Expected sale price', row.resale > 0 ? money(row.resale) : 'Unknown'],
          ['Purchase price', acquisition],
          ['Other costs', money(row.costs || 0)],
          ['Travel', travel],
          ['Estimated profit', net == null ? 'Unknown' : money(net)],
        ]) {
          const entry = document.createElement('div'),
            term = document.createElement('dt'),
            amount = document.createElement('dd');
          term.textContent = label;
          amount.textContent = value;
          entry.append(term, amount);
          detail.append(entry);
        }
        if (net != null) detail.lastElementChild.dataset.result = net < 0 ? 'loss' : 'profit';
        const breakdown = document.createElement('details');
        breakdown.className = 'inventory-breakdown';
        breakdown.open = !window.matchMedia('(max-width: 520px)').matches;
        const summary = document.createElement('summary');
        summary.textContent = 'Cost breakdown';
        breakdown.append(summary, detail);
        button.closest('.inv-card')?.append(breakdown);
      }
    });
  };
  const analytics = renderAnalytics;
  renderAnalytics = function () {
    analytics();
    const caption = document.querySelector('#native-sales-chart + .mp-chart-readout');
    if (caption) {
      const count = nativeState.sales.length;
      caption.textContent = count + (count === 1 ? ' sale' : ' sales') + ' recorded · AUD';
      if (count) {
        for (const key of ['Revenue', 'Profit', 'Loss']) {
          const legend = document.createElement('span');
          legend.className = 'sale-key';
          legend.dataset.metric = key;
          legend.textContent = key;
          caption.append(legend);
        }
      }
    }
    for (const heading of document.querySelectorAll('#mp-business .mp-chart-panel h3')) {
      if (heading.textContent === 'Automation efficiency') heading.parentElement.remove();
    }
    const expenses = Object.values(nativeState.travelExpenses || {}).reduce(
      (total, value) => total + value,
      0,
    );
    const grid = document.querySelector('#mp-business .mp-money-grid');
    const profitLabel = grid?.querySelector('.mp-money-stat:nth-child(2) span');
    if (profitLabel) profitLabel.textContent = 'Realised profit';
    if (grid)
      for (const group of new Set(nativeState.sales.map((s) => s.travelGroup).filter(Boolean))) {
        const members = rows.filter((r) => r.travel?.group === group).sort((a, b) => a.id - b.id);
        if (!members.length) continue;
        const form = document.createElement('form');
        form.className = 'trip-adjustment';
        const label = document.createElement('label');
        const heading = document.createElement('h3');
        heading.textContent = 'Update trip cost';
        const explanation = document.createElement('p');
        explanation.textContent = 'Review the effect on each item before saving the actual trip total.';
        label.textContent = 'Actual trip total (A$)';
        const field = document.createElement('input');
        field.required = true;
        field.inputMode = 'decimal';
        field.value = (members[0].travel.tripCents / 100).toFixed(2);
        field.setAttribute('aria-label', 'Actual trip total (A$)');
        label.append(field);
        const save = document.createElement('button');
        save.className = 'mp-small-button';
        save.textContent = 'Update trip total';
        const preview = document.createElement('div');
        preview.className = 'trip-preview';
        preview.setAttribute('aria-live', 'polite');
        const updatePreview = () => {
          preview.replaceChildren();
          if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(field.value)) return;
          const [whole, fraction = ''] = field.value.split('.'),
            total = Number(whole) * 100 + Number((fraction + '00').slice(0, 2));
          members.forEach((row, i) => {
            const sale = nativeState.sales.find((s) => s.itemId === row.id && s.travelGroup === group),
              share = Math.floor(total / members.length) + (i < total % members.length ? 1 : 0),
              line = document.createElement('p');
            const oldShare = row.travel.shareCents;
            const oldProfit = sale
              ? sale.baseCostKnown === false
                ? null
                : sale.revenue - sale.cost
              : row.costKnown === false
                ? null
                : row.resale - row.offer - (row.costs || 0) - oldShare / 100;
            const newProfit = oldProfit == null ? null : oldProfit + (oldShare - share) / 100;
            line.textContent =
              row.name +
              ' · Travel ' +
              money(oldShare / 100) +
              ' → ' +
              money(share / 100) +
              ' · ' +
              (sale ? 'Recorded profit' : 'Estimated net') +
              ' ' +
              (oldProfit == null ? 'unknown' : money(oldProfit)) +
              ' → ' +
              (newProfit == null ? 'unknown' : money(newProfit));
            preview.append(line);
          });
        };
        field.addEventListener('input', updatePreview);
        updatePreview();
        const feedback = document.createElement('p');
        feedback.className = 'trip-feedback';
        feedback.setAttribute('role', 'status');
        form.append(heading, explanation, label, preview, save, feedback);
        grid.after(form);
        form.onsubmit = (e) => {
          e.preventDefault();
          if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(field.value)) {
            feedback.textContent = 'Enter a total in AUD with up to two decimal places.';
            return;
          }
          const cents = Math.round(Number(field.value) * 100);
          const sales = nativeState.sales.filter((s) => s.travelGroup === group);
          const sold = members.filter((r) => r.view === 'Sold');
          if (
            !sold.length ||
            sales.length !== sold.length ||
            members.some((r) =>
              r.view === 'Sold'
                ? sales.filter((s) => s.itemId === r.id && s.travelCents === r.travel.shareCents).length !== 1
                : r.view !== 'Stock' || r.qty !== 1,
            ) ||
            members.reduce((a, r) => a + r.travel.shareCents, 0) !== members[0].travel.tripCents
          ) {
            feedback.textContent = 'Trip membership changed. Review this sale manually.';
            return;
          }
          if (!confirm('Replace the trip total for all listed items and update realised profit?')) return;
          members.forEach((row, i) => {
            const share = Math.floor(cents / members.length) + (i < cents % members.length ? 1 : 0);
            const sale = sales.find((s) => s.itemId === row.id);
            if (sale) {
              sale.cost = (Math.round(sale.cost * 100) - sale.travelCents + share) / 100;
              sale.travelCents = share;
              sale.costKnown = sale.baseCostKnown;
            }
            const profile = row.travel.profile;
            if (profile.method === 'delivery') {
              profile.fee = { actual: cents };
              delete profile.handover;
            } else profile.recorded = { actual: cents };
            Object.assign(row.travel, { tripCents: cents, shareCents: share, kind: 'actual' });
          });
          saveSoon();
          render();
        };
      }
    const business = document.querySelector('#mp-business');
    if (business && nativeState.sales.length) {
      const detail = document.createElement('details');
      detail.className = 'mp-chart-panel inventory-sale-breakdown';
      const summary = document.createElement('summary');
      summary.textContent = 'Sale cost breakdown';
      detail.append(summary);
      for (const sale of nativeState.sales.slice().reverse()) {
        const row = document.createElement('p');
        const known = sale.baseCostKnown ?? sale.costKnown;
        const travel = sale.travelCents;
        const base = travel == null ? null : sale.cost - travel / 100;
        const saleDate = Number.isFinite(Date.parse(sale.date))
          ? new Intl.DateTimeFormat('en-AU', {
              dateStyle: 'medium',
              ...(window.vectorZone ? { timeZone: window.vectorZone } : {}),
            }).format(new Date(sale.date))
          : '';
        row.textContent =
          sale.name +
          (saleDate ? ' · ' + saleDate : '') +
          ' · Revenue ' +
          money(sale.revenue) +
          ' · Purchase and other costs ' +
          (known === false ? 'unknown' : base == null ? 'included in recorded total' : money(base)) +
          ' · Travel ' +
          (travel == null ? 'not separately recorded' : money(travel / 100)) +
          ' · ' +
          (sale.costKnown === false ? 'Profit incomplete' : 'Profit ' + money(sale.revenue - sale.cost));
        detail.append(row);
      }
      business.append(detail);
    }
    if (grid && expenses) {
      const stat = document.createElement('div');
      stat.className = 'mp-money-stat';
      const label = document.createElement('span');
      label.textContent = 'Unsuccessful trip expenses';
      const amount = document.createElement('strong');
      amount.textContent = money(expenses / 100);
      stat.append(label, amount);
      grid.append(stat);
    }
  };
  window.vectorTravel = {
    preview: ({ ids, args, result }) => {
      if (!result || !Number.isSafeInteger(result.tripCents) || result.tripCents < 0)
        throw Error('A known trip cost is required.');
      const selected = ids.map((id) =>
        rows.find((row) => row.id === id && row.view === 'Stock' && row.qty === 1),
      );
      if (!selected.length || selected.some((row) => !row) || selected.length !== args.itemCount)
        throw Error('Select one inventory item for each item sharing the trip.');
      const groups = new Set(selected.map((row) => row.travel?.group).filter(Boolean));
      if (groups.size > 1) throw Error('Items belong to different trips. Review them separately.');
      const group = [...groups][0],
        prior = group ? rows.filter((row) => row.travel?.group === group) : [];
      if (prior.some((row) => row.view !== 'Stock' || row.qty !== 1))
        throw Error('This trip includes an item already sold or changed. Review its accounting manually.');
      const sorted = [...selected].sort((a, b) => a.id - b.id),
        affected = [...sorted, ...prior.filter((row) => !selected.includes(row))];
      return affected.map((row) => {
        const index = sorted.indexOf(row),
          oldShare = row.travel?.shareCents ?? null,
          newShare =
            index < 0
              ? null
              : Math.floor(result.tripCents / sorted.length) +
                (index < result.tripCents % sorted.length ? 1 : 0);
        const known = row.costKnown !== false;
        const base = row.resale - row.offer - (row.costs || 0);
        return {
          id: row.id,
          name: row.name,
          oldShare,
          newShare,
          oldNet: known && oldShare != null ? Math.round(base * 100) - oldShare : null,
          newNet: known && newShare != null ? Math.round(base * 100) - newShare : null,
        };
      });
    },
    previewFailure: ({ context, result }) => {
      if (!result || !Number.isSafeInteger(result.tripCents) || result.tripCents < 0)
        throw Error('A known trip cost is required.');
      const anchor = rows.find((row) => row.id === context?.rowId && row.view === 'Stock' && row.qty === 1);
      if (!anchor) throw Error('Inventory changed. Reopen the calculator.');
      const group = anchor.travel?.group,
        prior = group ? rows.filter((row) => row.travel?.group === group) : [anchor];
      if (prior.some((row) => row.view !== 'Stock' || row.qty !== 1))
        throw Error('This trip includes an item already sold or changed. Review its accounting manually.');
      return prior.map((row) => ({
        name: row.name,
        oldShare: row.travel?.shareCents ?? null,
        oldNet:
          row.costKnown === false || row.travel?.shareCents == null
            ? null
            : Math.round((row.resale - row.offer - (row.costs || 0)) * 100) - row.travel.shareCents,
      }));
    },
    items: () =>
      rows
        .filter((r) => r.view === 'Stock' && r.qty === 1)
        .map((r) => ({
          id: r.id,
          name: r.name,
          group: r.travel?.group || null,
          offer: r.offer,
          resale: r.resale,
          other: r.costs || 0,
          profile: r.travel?.profile || null,
        })),
    save: ({ context, ids, args, result, failedTrip }) => {
      if (!result || !Number.isSafeInteger(result.tripCents) || result.tripCents < 0)
        throw Error('A known trip cost is required before saving.');
      let selected = ids.map((id) => rows.find((r) => r.id === id && r.view === 'Stock' && r.qty === 1));
      if (selected.some((r) => !r)) throw Error('Inventory changed. Reopen the calculator.');
      if (context?.item) {
        if (selected.length || args.itemCount !== 1)
          throw Error('Save the found item as one item first, then combine it with other inventory.');
        if (context.item.url && rows.some((r) => r.sourceURL === context.item.url))
          throw Error('This listing is already in inventory.');
        const id = nextID(),
          ask = args.resaleCents / 100;
        if (!(ask > 0)) throw Error('Enter a resale value above zero to save inventory.');
        const row = {
          id,
          name: String(context.item.title || 'Marketplace item'),
          sku: 'INV-' + id,
          qty: 1,
          offer: args.purchaseCents / 100,
          ask,
          minimum: ask,
          resale: ask,
          costs: args.otherCents / 100,
          category: 'Marketplace',
          condition: '',
          location: '',
          photo: '',
          view: 'Stock',
          stockTracked: true,
          costKnown: true,
          policy: 'store',
          detail: '',
          url: '',
          sourceURL: context.item.url,
        };
        rows.push(row);
        selected = [row];
      }
      if (failedTrip) {
        const anchor = rows.find((r) => r.id === context?.rowId && r.view === 'Stock' && r.qty === 1);
        const actual =
          args.profile.method === 'delivery' ? args.profile.fee?.actual : args.profile.recorded?.actual;
        if (
          !anchor ||
          actual == null ||
          (args.profile.method === 'delivery' && args.profile.handover?.enabled)
        )
          throw Error('Enter an actual total trip cost to record an unsuccessful trip.');
        const group = anchor.travel?.group || anchor.failedTripGroup || crypto.randomUUID();
        const prior = rows.filter((r) => r.travel?.group === group);
        if (prior.some((r) => r.view !== 'Stock' || r.qty !== 1))
          throw Error('This trip includes an item already sold or changed. Review its accounting manually.');
        for (const r of prior) delete r.travel;
        anchor.failedTripGroup = group;
        const expenses = nativeState.travelExpenses || (nativeState.travelExpenses = {});
        expenses[group] = result.tripCents;
        saveSoon();
        render();
        return 0;
      }
      if (!selected.length || selected.length !== args.itemCount)
        throw Error('Select one inventory item for each item sharing the trip.');
      const oldGroups = new Set(selected.map((r) => r.travel?.group).filter(Boolean));
      if (oldGroups.size > 1) throw Error('Items belong to different trips. Review them separately.');
      const group =
        [...oldGroups][0] || selected.find((r) => r.failedTripGroup)?.failedTripGroup || crypto.randomUUID();
      const prior = rows.filter((r) => r.travel?.group === group);
      if (prior.some((r) => r.view !== 'Stock' || r.qty !== 1))
        throw Error('This trip includes an item already sold or changed. Review its accounting manually.');
      if (nativeState.travelExpenses) delete nativeState.travelExpenses[group];
      for (const r of selected) delete r.failedTripGroup;
      for (const r of prior) if (!selected.includes(r)) delete r.travel;
      const sorted = [...selected].sort((a, b) => a.id - b.id),
        base = Math.floor(result.tripCents / sorted.length),
        extra = result.tripCents % sorted.length;
      const kind =
        args.profile.method === 'delivery' &&
        args.profile.fee?.actual != null &&
        !args.profile.handover?.enabled
          ? 'actual'
          : args.profile.recorded?.actual != null
            ? 'actual'
            : args.profile.method === 'delivery' &&
                args.profile.fee?.quote != null &&
                !args.profile.handover?.enabled
              ? 'quote'
              : 'estimate';
      sorted.forEach((r, i) => {
        r.travel = {
          group,
          shareCents: base + (i < extra ? 1 : 0),
          tripCents: result.tripCents,
          kind,
          profile: args.profile,
        };
      });
      saveSoon();
      render();
      return sorted.length;
    },
  };
})();
