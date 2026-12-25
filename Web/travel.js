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
    document.querySelectorAll('[data-stock-edit]').forEach((button) => {
      const row = rows.find((r) => r.id === Number(button.dataset.stockEdit));
      if (!row || row.qty !== 1) return;
      const control = document.createElement('button');
      control.type = 'button';
      control.className = 'mp-small-button';
      control.textContent = 'Travel & profit';
      control.onclick = () => window.openAustralia(api, { rowId: row.id });
      button.after(control);
      if (row.travel) {
        const label = document.createElement('small');
        label.textContent =
          'Travel ' +
          (row.travel.shareCents == null ? 'unknown' : money(row.travel.shareCents / 100)) +
          ' · ' +
          row.travel.kind;
        control.after(label);
      }
    });
  };
  const analytics = renderAnalytics;
  renderAnalytics = function () {
    analytics();
    const expenses = Object.values(nativeState.travelExpenses || {}).reduce(
      (total, value) => total + value,
      0,
    );
    const grid = document.querySelector('#mp-business .mp-money-grid');
    if (grid)
      for (const group of new Set(nativeState.sales.map((s) => s.travelGroup).filter(Boolean))) {
        const members = rows.filter((r) => r.travel?.group === group).sort((a, b) => a.id - b.id);
        if (!members.length) continue;
        const form = document.createElement('form');
        form.className = 'mp-money-stat';
        const label = document.createElement('label');
        label.textContent = 'Actual trip total (A$) · ' + members.map((x) => x.name).join(', ');
        const field = document.createElement('input');
        field.required = true;
        field.inputMode = 'decimal';
        field.value = (members[0].travel.tripCents / 100).toFixed(2);
        field.setAttribute('aria-label', 'Actual trip total (A$)');
        label.append(field);
        const save = document.createElement('button');
        save.className = 'mp-small-button';
        save.textContent = 'Update trip total';
        form.append(label, save);
        grid.after(form);
        form.onsubmit = (e) => {
          e.preventDefault();
          if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(field.value))
            return alert('Enter a total in AUD with up to two decimal places.');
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
          )
            return alert('Trip membership changed. Review this sale manually.');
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
