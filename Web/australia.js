(() => {
  'use strict';
  const esc = (x) =>
    String(x ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const money = (n) =>
    n == null
      ? 'Unknown'
      : new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' })
          .formatToParts(n / 100)
          .map((p) => (p.type === 'currency' ? 'A$' : p.value))
          .join('');
  const cents = (s) => {
    if (!/^\d+(?:\.\d{1,2})?$/.test(String(s))) throw Error('Enter money as dollars and cents.');
    const [a, b = ''] = String(s).split('.');
    const n = Number(a) * 100 + Number((b + '00').slice(0, 2));
    if (!Number.isSafeInteger(n)) throw Error('Amount is too large.');
    return n;
  };
  const optional = (form, name, scale = 1) => {
    const v = form.elements[name].value.trim();
    if (v === '') return null;
    const digits = scale === 1000 ? 3 : scale === 100 ? 2 : 0;
    if (!new RegExp('^\\d+' + (digits ? '(?:\\.\\d{1,' + digits + '})?' : '') + '$').test(v))
      throw Error('Check ' + name + '.');
    const [whole, fraction = ''] = v.split('.');
    const n = Number(whole) * scale + Number((fraction + '0'.repeat(digits)).slice(0, digits) || 0);
    if (!Number.isSafeInteger(n)) throw Error('Check ' + name + '.');
    return n;
  };
  window.openAustralia = async (call, context = {}) => {
    if (document.getElementById('au-dialog')) return;
    const previous = document.activeElement,
      overlay = document.createElement('dialog');
    overlay.id = 'au-dialog';
    overlay.setAttribute('aria-labelledby', 'au-title');
    overlay.innerHTML = `<div class="au-backdrop"><section class="au-panel"><header><div><span class="au-eyebrow">AUSTRALIAN WORKSPACE</span><h2 id="au-title">Location & deal calculator</h2><p>Set your search area and compare a deal in Australian dollars.</p></div><button type="button" data-close aria-label="Close">Close</button></header><p class="au-error" role="alert"></p><form id="au-settings"><h3>Search area</h3><p>Choose a locality and match its radius in Marketplace. Locality centres are approximate. Data from <a href="https://www.geonames.org/" target="_blank" rel="noreferrer">GeoNames</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>, adapted for this directory.</p><div class="au-grid"><label>Find home suburb or postcode<input name="homeSearch" autocomplete="off" placeholder="Search locality"></label><label>Home location<select name="home"><option value="">Select a location</option></select></label><label>Time zone<select name="timezone" required><option value="">Select a time zone</option></select></label><label>Search radius (km)<input name="radius" type="number" min="1" max="500" required></label></div><label class="au-check"><input name="custom" type="checkbox"> My locality is missing</label><div data-manual hidden><p>Unverified area. Choose the time zone above and enter driving distances manually.</p><div class="au-grid"><label>Locality name<input name="locality" maxlength="80"></label><label>State or territory<select name="region"><option value="">Choose</option><option>ACT</option><option>NSW</option><option>NT</option><option>QLD</option><option>SA</option><option>TAS</option><option>VIC</option><option>WA</option></select></label><label>Postcode<input name="postcode" inputmode="numeric" maxlength="4"></label></div></div><label class="au-check"><input name="pickup" type="checkbox"> I can collect purchases locally</label><button class="au-primary" type="submit">Save preferences</button><span data-saved role="status"></span></form><form id="au-estimate"><h3>Deal calculator</h3><p>Enter expenses and limits for one item. The trip cost is shared across all items. Blank optional extras are excluded.</p><div class="au-grid"><label>Transport method<select name="method"><option value="petrol">Petrol</option><option value="diesel">Diesel</option><option value="ev-home">EV · home charging</option><option value="ev-public">EV · public charging</option><option value="delivery">Manual delivery / Uber Parcel</option></select></label><label>Items sharing trip<input name="itemCount" type="number" min="1" max="100" step="1" value="1" required></label><label>Resale value (A$)<input name="resale" inputmode="decimal" required></label><label>Purchase price (A$)<input name="purchase" inputmode="decimal" required></label><label>Other expenses (A$)<input name="other" inputmode="decimal" required></label><label>Minimum profit (A$)<input name="minProfit" inputmode="decimal" required></label><label>Minimum return (%)<input name="roi" type="number" min="0" step="0.01" required></label><label>Maximum offer (A$)<input name="maxOffer" inputmode="decimal" required></label></div><div data-driving><h4>Pickup route & vehicle</h4><p>Select a destination for estimated road distances from your saved home locality, or enter both legs manually. Verify the actual pickup point separately.</p><div class="au-grid"><label>Find destination<input name="destinationSearch" autocomplete="off" placeholder="Search locality"></label><label>Destination for automatic route<select name="destination"><option value="">Use manual distance</option></select></label><label>Outbound distance (km)<input name="outbound" type="number" min="0" step="0.001"></label><label>Return distance (km)<input name="return" type="number" min="0" step="0.001"></label><label>Consumption (litres or kWh / 100 km)<input name="energy" type="number" min="0" step="0.001"></label><label>Energy price (A$ / litre or kWh)<input name="energyPrice" inputmode="decimal"></label><label>Actual total trip cost (A$, optional)<input name="actualTrip" inputmode="decimal"></label></div></div><div data-delivery hidden><h4>Delivery</h4><div class="au-grid"><label>Delivery fee (A$)<input name="fee" inputmode="decimal"></label><label>Fee type<select name="feeType"><option value="estimate">Estimate</option><option value="quote">Quote</option><option value="actual">Actual</option></select></label></div></div><details><summary>Additional transport costs</summary><div class="au-grid"><label>Wear (A$ / km; pickup only)<input name="wear" inputmode="decimal"></label><label>Time (minutes)<input name="minutes" type="number" min="0" step="1"></label><label>Time rate (A$ / hour)<input name="hourly" inputmode="decimal"></label><label>Parking (A$; pickup only)<input name="parking" inputmode="decimal"></label><label>Tolls (A$; pickup only)<input name="tolls" inputmode="decimal"></label></div></details><button class="au-primary" type="submit">Calculate deal</button><div data-result role="status"></div></form></section></div>`;
    document.body.append(overlay);
    overlay.showModal?.();
    overlay.addEventListener('cancel', (e) => {
      e.preventDefault();
      close();
    });
    if (context.item) {
      const intro = overlay.querySelector('#au-estimate h3');
      const description = document.createElement('p');
      description.textContent = 'Listing: ' + String(context.item.title || 'Marketplace item');
      intro.after(description);
    }
    const panel = overlay.querySelector('.au-panel'),
      settings = overlay.querySelector('#au-settings'),
      form = overlay.querySelector('#au-estimate'),
      error = overlay.querySelector('.au-error');
    if(context.item&&Number.isSafeInteger(context.item.priceCents))form.elements.purchase.value=(context.item.priceCents/100).toFixed(2);
    const candidates = window.vectorTravel?.items() || [];
    const existingGroup = candidates.find((x) => x.id === context.rowId)?.group;
    if (existingGroup)
      form.elements.itemCount.value = String(candidates.filter((x) => x.group === existingGroup).length);
    if (context.rowId) {
      const row = candidates.find((x) => x.id === context.rowId);
      if (row) {
        form.elements.purchase.value = String(row.offer);
        form.elements.resale.value = String(row.resale);
        form.elements.other.value = String(row.other);
      }
    }
    let homeId = '',
      homeResults = [],
      savedHomeId = '',
      revision = 0;
    const close = () => {
      overlay.close?.();
      overlay.remove();
      previous?.focus();
    };
    overlay.querySelector('[data-close]').onclick = close;
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
    });
    overlay.querySelector('[data-close]').focus();
    const showError = (e) => {
      error.textContent = e?.message || '';
      if (e) error.scrollIntoView?.({ block: 'nearest' });
    };
    const options = (select, items, placeholder) => {
      select.innerHTML =
        '<option value="">' +
        placeholder +
        '</option>' +
        items
          .map(
            (p) =>
              '<option ' +
              (p.postalOnly ? 'disabled ' : '') +
              'value="' +
              esc(p.id) +
              '">' +
              esc(p.name) +
              ', ' +
              esc(p.state) +
              ' ' +
              esc(p.postcode) +
              (p.postalOnly ? ' · postal only' : '') +
              '</option>',
          )
          .join('');
    };
    const find = (input, select, isHome) => {
      let timer,
        sequence = 0;
      input.addEventListener('input', () => {
        clearTimeout(timer);
        const query = input.value.trim(),
          current = ++sequence;
        if (isHome) homeId = '';
        else for (const k of ['outbound', 'return']) form.elements[k].disabled = false;
        options(select, [], isHome ? 'Select a location' : 'Use manual distance');
        if (!query) return;
        timer = setTimeout(async () => {
          try {
            const rows = await call({ action: 'places', query });
            if (current !== sequence) return;
            if (isHome) homeResults = rows;
            options(select, rows, isHome ? 'Select a location' : 'Use manual distance');
          } catch (e) {
            showError(e);
          }
        }, 250);
      });
    };
    find(settings.elements.homeSearch, settings.elements.home, true);
    find(form.elements.destinationSearch, form.elements.destination, false);
    settings.elements.home.onchange = () => {
      homeId = settings.elements.home.value;
      const p = homeResults.find((p) => p.id === homeId);
      if (p?.timezone) settings.elements.timezone.value = p.timezone;
    };
    const updateCustom = () => {
      const custom = settings.elements.custom.checked;
      overlay.querySelector('[data-manual]').hidden = !custom;
      for (const k of ['homeSearch', 'home']) settings.elements[k].disabled = custom;
      for (const k of ['destinationSearch', 'destination']) form.elements[k].disabled = custom;
      for (const k of ['outbound', 'return'])
        form.elements[k].disabled = !custom && !!form.elements.destination.value;
    };
    settings.elements.custom.onchange = updateCustom;
    const manualEstimate = candidates.find((row) => row.id === context.rowId)?.profile?.recorded?.estimate;
    const useEstimate = document.createElement('input');
    if (Number.isSafeInteger(manualEstimate)) {
      const label = document.createElement('label');
      useEstimate.type = 'checkbox';
      useEstimate.checked = true;
      label.append(useEstimate, ' Use saved trip estimate of ' + money(manualEstimate) +
        '. Clear to recalculate from distance and vehicle costs.');
      overlay.querySelector('[data-driving]').prepend(label);
      form.addEventListener('input', event => {
        if (event.target !== useEstimate && (event.target.closest('[data-driving]') ||
          ['method','minutes','hourly','parking','tolls','wear','destination'].includes(event.target.name)))
          useEstimate.checked = false;
      });
    }
    const updateMethod = () => {
      const delivery = form.elements.method.value === 'delivery';
      overlay.querySelector('[data-driving]').hidden = delivery;
      overlay.querySelector('[data-delivery]').hidden = !delivery;
    };
    form.elements.method.onchange = updateMethod;
    const amount = (f, key) => {
      const v = f.elements[key].value.trim();
      return v === '' ? null : cents(v);
    };
    const profile = () => {
      const method = form.elements.method.value,
        minutes = optional(form, 'minutes'),
        hourly = amount(form, 'hourly'),
        time = { enabled: minutes !== null || hourly !== null, minutes, centsPerHour: hourly };
      if (method === 'delivery') {
        const fee = amount(form, 'fee');
        return { method, fee: fee === null ? {} : { [form.elements.feeType.value]: fee }, handover: time };
      }
      const wear = amount(form, 'wear'),
        parking = amount(form, 'parking'),
        tolls = amount(form, 'tolls');
      return {
        method,
        outboundMetres: optional(form, 'outbound', 1000),
        returnMetres: optional(form, 'return', 1000),
        energyMilliUnitsPer100Km: optional(form, 'energy', 1000),
        energyCentsPerUnit: amount(form, 'energyPrice'),
        recorded: amount(form, 'actualTrip') === null ? {} : { actual: amount(form, 'actualTrip') },
        wear: { enabled: wear !== null, centsPerKm: wear },
        time,
        parking: { enabled: parking !== null, cents: parking },
        tolls: { enabled: tolls !== null, cents: tolls },
      };
    };
    settings.inert = form.inert = true;
    try {
      const data = await call({ action: 'status' }),
        p = data.settings || {};
      settings.elements.timezone.innerHTML =
        '<option value="">Select a time zone</option>' +
        data.timezones.map((z) => '<option>' + esc(z) + '</option>').join('');
      if (p.manual) {
        settings.elements.custom.checked = true;
        settings.elements.locality.value = p.manual.name;
        settings.elements.region.value = p.manual.state;
        settings.elements.postcode.value = p.manual.postcode;
        updateCustom();
      } else if (data.place) {
        homeResults = [data.place];
        options(settings.elements.home, homeResults, 'Select a location');
        settings.elements.home.value = data.place.id;
        savedHomeId = homeId = data.place.id;
      }
      settings.elements.timezone.value = p.timezone || '';
      settings.elements.radius.value = p.radiusKm ?? '';
      settings.elements.pickup.checked = !!p.pickup;
      const saved = candidates.find((x) => x.id === context.rowId)?.profile || p.profile;
      if (saved) {
        form.elements.method.value = saved.method || 'petrol';
        if (saved.energyMilliUnitsPer100Km != null)
          form.elements.energy.value = saved.energyMilliUnitsPer100Km / 1000;
        if (saved.energyCentsPerUnit != null)
          form.elements.energyPrice.value = (saved.energyCentsPerUnit / 100).toFixed(2);
        for (const [key, component] of [
          ['wear', saved.wear],
          ['parking', saved.parking],
          ['tolls', saved.tolls],
        ])
          if (component?.enabled && component.cents != null)
            form.elements[key].value = (component.cents / 100).toFixed(2);
        if (saved.wear?.enabled && saved.wear.centsPerKm != null)
          form.elements.wear.value = (saved.wear.centsPerKm / 100).toFixed(2);
        const tm = saved.method === 'delivery' ? saved.handover : saved.time;
        if (tm?.enabled) {
          if (tm.minutes != null) form.elements.minutes.value = tm.minutes;
          if (tm.centsPerHour != null) form.elements.hourly.value = (tm.centsPerHour / 100).toFixed(2);
        }
        if (saved.recorded?.actual != null)
          form.elements.actualTrip.value = (saved.recorded.actual / 100).toFixed(2);
        if (saved.outboundMetres != null) form.elements.outbound.value = saved.outboundMetres / 1000;
        if (saved.returnMetres != null) form.elements.return.value = saved.returnMetres / 1000;
        for (const key of ['actual', 'quote', 'estimate'])
          if (saved.fee?.[key] != null) {
            form.elements.feeType.value = key;
            form.elements.fee.value = (saved.fee[key] / 100).toFixed(2);
            break;
          }
      }
      updateMethod();
    } catch (e) {
      showError(e);
    }
    settings.inert = form.inert = false;
    settings.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const manual = settings.elements.custom.checked
          ? {
              name: settings.elements.locality.value,
              state: settings.elements.region.value,
              postcode: settings.elements.postcode.value,
            }
          : undefined;
        if (!manual && (!homeId || homeId !== settings.elements.home.value))
          throw Error('Choose a home location.');
        const preference = profile();
        // Never carry one collection's actual cost or delivery quote into another deal.
        if (preference.method === 'delivery') preference.fee = {};
        else delete preference.recorded;
        const response = await call({
          action: 'save',
          settings: {
            placeId: manual ? 'manual' : homeId,
            manual,
            timezone: settings.elements.timezone.value,
            radiusKm: Number(settings.elements.radius.value),
            pickup: settings.elements.pickup.checked,
            profile: preference,
          },
        });
        savedHomeId = response?.place?.id || homeId;
        overlay.querySelector('[data-saved]').textContent = ' Saved';
        document.dispatchEvent(new CustomEvent('vector-area-saved'));
        showError(null);
      } catch (e) {
        showError(e);
      }
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const destinationId = settings.elements.custom.checked ? '' : form.elements.destination.value,
          roi = optional(form, 'roi', 100),
          itemCount = optional(form, 'itemCount');
        if (!itemCount) throw Error('Enter at least one item.');
        const args = {
          action: 'estimate',
          resaleCents: cents(form.elements.resale.value),
          purchaseCents: cents(form.elements.purchase.value),
          otherCents: cents(form.elements.other.value),
          minProfitCents: cents(form.elements.minProfit.value),
          minRoiBps: roi,
          maxOfferCents: cents(form.elements.maxOffer.value),
          itemCount,
          profile: profile(),
        };
        if (useEstimate.checked && args.profile.method !== 'delivery' && args.profile.recorded.actual == null) {
          args.profile.recorded = { estimate: manualEstimate };
        } else if (destinationId && args.profile.method !== 'delivery' && args.profile.recorded?.actual == null) {
          if (!homeId || homeId !== savedHomeId) throw Error('Save your home location before routing.');
          args.destinationId = destinationId;
        }
        const current = ++revision;
        const result = overlay.querySelector('[data-result]');
        result.textContent = 'Calculating…';
        const r = await call(args);
        if (current !== revision) return;
        overlay.querySelector('[data-result]').innerHTML =
          '<h4>Estimate · ' +
          esc(r.source) +
          '</h4>' +
          (r.source === 'unavailable'
            ? '<p>Check the energy use, costs and both driving distances. If automatic routing is unavailable, clear the destination and enter kilometres manually.</p>'
            : r.source === 'delivery'
              ? '<p>Manual delivery fee in AUD</p>'
              : args.profile.recorded?.estimate != null
              ? '<p>Saved manual trip estimate.</p>'
            : r.outboundMetres == null || r.returnMetres == null
                ? '<p>Actual total trip cost entered.</p>'
                : '<p>' +
                  esc(r.outboundMetres / 1000) +
                  ' km out · ' +
                  esc(r.returnMetres / 1000) +
                  ' km back' +
                  (r.source === 'osrm'
                    ? ' · Approximate road route · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>'
                    : '') +
                  '</p>') +
          '<div class="au-results"><span>Trip <strong>' +
          money(r.tripCents) +
          '</strong></span><span>Per item <strong>' +
          money(r.shareCents) +
          '</strong></span><span>Profit <strong>' +
          money(r.profitCents) +
          '</strong></span><span>Return <strong>' +
          (r.roi == null ? 'Unknown' : esc((r.roi * 100).toFixed(1)) + '%') +
          '</strong></span><span>Maximum offer <strong>' +
          money(r.ceilingCents) +
          '</strong></span></div><p>Trip shares · ' +
          esc((r.allocations || []).map(money).join(', ') || 'Unknown') +
          '</p>';
        if (window.vectorTravel && (context.item || context.rowId)) {
          const picker = document.createElement('fieldset');
          const legend = document.createElement('legend');
          legend.textContent = context.item ? 'Save this result' : 'Inventory items sharing this trip';
          picker.append(legend);
          if (context.item) {
            const label = document.createElement('label'),
              check = document.createElement('input');
            check.type = 'checkbox';
            check.dataset.acquired = 'true';
            label.append(
              check,
              document.createTextNode(' I have acquired this item and want to add it to inventory.'),
            );
            picker.append(label);
          }
          if (context.rowId)
            for (const item of candidates) {
              const label = document.createElement('label'),
                checkbox = document.createElement('input');
              checkbox.type = 'checkbox';
              checkbox.value = String(item.id);
              checkbox.checked =
                item.id === context.rowId || (!!existingGroup && existingGroup === item.group);
              label.append(checkbox, document.createTextNode(' ' + item.name));
              picker.append(label);
            }
          const impact = document.createElement('div');
          impact.setAttribute('aria-live', 'polite');
          picker.append(impact);
          const updateImpact = () => {
            impact.replaceChildren();
            if (context.item) return;
            try {
              const ids = [...picker.querySelectorAll('input:checked')].map((x) => Number(x.value));
              const entries = window.vectorTravel.preview({ ids, args, result: r });
              const heading = document.createElement('strong');
              heading.textContent = 'Before saving · affected items';
              impact.append(heading);
              for (const entry of entries) {
                const line = document.createElement('p');
                line.textContent =
                  entry.name +
                  ' · Travel ' +
                  money(entry.oldShare) +
                  ' → ' +
                  money(entry.newShare) +
                  ' · Estimated net ' +
                  money(entry.oldNet) +
                  ' → ' +
                  money(entry.newNet);
                impact.append(line);
              }
            } catch (error) {
              impact.textContent = error.message;
            }
          };
          picker.addEventListener('change', updateImpact);
          updateImpact();
          const save = document.createElement('button');
          save.type = 'button';
          save.textContent = context.item
            ? 'Save item and travel to inventory'
            : 'Save travel to selected items';
          save.onclick = () => {
            try {
              if (context.item && !picker.querySelector('[data-acquired]').checked)
                throw Error('Confirm that you have acquired the item before adding inventory.');
              const ids = context.item
                ? []
                : [...picker.querySelectorAll('input:checked')].map((x) => Number(x.value));
              const count = window.vectorTravel.save({ context, ids, args, result: r });
              save.disabled = true;
              save.textContent = 'Saved to ' + count + ' item' + (count === 1 ? '' : 's');
              showError(null);
            } catch (e) {
              showError(e);
            }
          };
          picker.append(save);
          if (context.rowId) {
            const failed = document.createElement('button');
            failed.type = 'button';
            failed.textContent = 'Record unsuccessful trip';
            failed.onclick = () => {
              try {
                const affected = window.vectorTravel.previewFailure({ context, result: r });
                const lines = affected.map(
                  (item) =>
                    item.name +
                    ': travel ' +
                    money(item.oldShare) +
                    ' → unallocated; estimated net ' +
                    money(item.oldNet) +
                    ' → unknown',
                );
                if (
                  !confirm(
                    'Record an unsuccessful trip expense of ' +
                      money(r.tripCents) +
                      '?\n\n' +
                      lines.join('\n'),
                  )
                )
                  return;
                window.vectorTravel.save({ context, ids: [], args, result: r, failedTrip: true });
                failed.disabled = true;
                failed.textContent = 'Unsuccessful trip recorded';
                showError(null);
              } catch (e) {
                showError(e);
              }
            };
            picker.append(failed);
          }
          result.append(picker);
        }
        showError(null);
        result.scrollIntoView?.({ block: 'nearest' });
      } catch (e) {
        overlay.querySelector('[data-result]').replaceChildren();
        showError(e);
      }
    };
    form.addEventListener('input', (event) => {
      if (event.target.closest('[data-result]')) return;
      revision++;
      overlay.querySelector('[data-result]').replaceChildren();
    });
    settings.addEventListener('input', () => {
      revision++;
      overlay.querySelector('[data-saved]').textContent = '';
      overlay.querySelector('[data-result]').replaceChildren();
    });
    form.elements.destination.onchange = () => {
      for (const k of ['outbound', 'return']) form.elements[k].disabled = !!form.elements.destination.value;
    };
  };
})();
