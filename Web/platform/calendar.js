(() => {
  // A free result belongs to one draft and one exact local window. Edits also
  // invalidate in-flight checks, even when the original values are restored.
  function pickupDraft(availability, booking) {
    const fields = ['start', 'end', 'before', 'after'];
    let generation = 0,
      checked = null;
    function key(inputs, zone) {
      return JSON.stringify([zone, ...fields.map((name) => inputs[name].value)]);
    }
    function copy(from, to) {
      for (const name of fields) to[name].value = from[name].value;
    }
    function invalidate() {
      generation++;
      checked = null;
      booking.confirmed.checked = false;
    }
    return {
      invalidate,
      isWindowField: (name) => fields.includes(name),
      useBooking() {
        copy(booking, availability);
        invalidate();
      },
      begin(zone) {
        invalidate();
        return { generation, key: key(availability, zone) };
      },
      current(check, zone) {
        return generation === check.generation && check.key === key(availability, zone);
      },
      accept(check, zone) {
        if (!this.current(check, zone)) return false;
        copy(availability, booking);
        booking.confirmed.checked = false;
        checked = check.key;
        return true;
      },
      valid(zone) {
        return checked !== null && checked === key(booking, zone) && checked === key(availability, zone);
      },
    };
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = { pickupDraft };
    return;
  }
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
      signal: ['status', 'booking_list'].includes(args.action) ? AbortSignal.timeout(15000) : undefined,
      body: JSON.stringify(bridge ? { id: 'zone', method: 'australia', args } : args),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok)
      throw Error(result.error || 'Unable to complete the calendar request. Check your connection.');
    return result;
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
    })().catch(() => {
      const status = document.querySelector('[role="status"]');
      status.classList.add('error');
      status.textContent = 'Calendar connection failed or was cancelled. Sign in and try again.';
    });
    return;
  }
  window.initCalendar = async (user) => {
    const root = document.getElementById('calendars');
    root.hidden = false;
    root.className = 'integration-section integration-panel';
    root.innerHTML = `<h2>Pickup availability</h2><p>Check connected calendars, including travel time. A free slot fills your draft. Only a confirmed booking creates an event.</p><p data-health aria-live="polite" tabindex="-1"></p><button type="button" data-retry hidden>Retry calendar status</button><div class="integration-actions" data-buttons></div>
 <p data-zone></p><form class="integration-form"><div class="integration-grid">
 <label>Pickup starts<input type="datetime-local" name="start" required></label>
 <label>Pickup ends<input type="datetime-local" name="end" required></label>
 <label>Travel before (min)<input type="number" name="before" min="0" max="1440" required></label>
 <label>Travel after (min)<input type="number" name="after" min="0" max="1440" required></label></div>
 <div class="integration-actions"><button disabled>Check availability</button></div></form><p role="status"></p><a href="#bookings" data-draft-link hidden>Continue to pickup draft</a><section data-booking id="bookings" tabindex="-1" aria-labelledby="bookings-heading"><h3 id="bookings-heading">Confirmed pickups</h3><p data-reason role="status"></p><a href="#calendars" data-check>Review calendar status</a><p>Enable booking for a calendar, then confirm the price, place and time agreed with the other person.</p><div class="integration-actions" data-write></div><div data-bookings></div><form class="integration-form" data-booking-form><h4 data-form-title>Book a confirmed pickup</h4><div class="integration-grid"><label>Calendar<select name="provider" required><option value="">Choose a calendar</option></select></label><label>Pickup starts<input name="start" type="datetime-local" required></label><label>Pickup ends<input name="end" type="datetime-local" required></label><label>Location<input name="location" maxlength="240" required></label><label>Agreed price (A$)<input name="price" inputmode="decimal" required></label><label>Conversation reference<input name="reference" maxlength="500" required></label><label>Travel before (minutes)<input name="before" type="number" min="0" max="1440" step="1" required></label><label>Travel after (minutes)<input name="after" type="number" min="0" max="1440" step="1" required></label><label>Reminder (minutes before)<input name="reminder" type="number" min="0" max="40320" step="1" required></label></div><div class="integration-actions"><button type="button" data-recheck disabled>Check draft availability</button></div><p data-slot role="status"></p><label><input name="confirmed" type="checkbox" required> I confirm the other person agreed to the price, time and place.</label><p>For a reschedule, choose a time and travel window that does not overlap the original booking.</p><div class="integration-actions"><button type="submit" disabled>Book pickup</button><button type="button" data-reset hidden>Cancel rescheduling</button></div></form><p data-booking-status role="status"></p></section>`;
    const form = root.querySelector('form'),
      status = root.querySelector('[role=status]'),
      buttons = root.querySelector('[data-buttons]');
    const call = (args) => send(user.id, args);
    let zone,
      bookingReady = false,
      saving = false;
    const draftLink = root.querySelector('[data-draft-link]');
    const recheck = root.querySelector('[data-recheck]');
    const slotStatus = root.querySelector('[data-slot]');
    const invalidate = () => {
      draft.invalidate();
      draftLink.hidden = true;
      bookButton.disabled = true;
      status.textContent = '';
      slotStatus.dataset.state = 'empty';
      slotStatus.textContent =
        'Check availability for these pickup times and travel buffers before confirming.';
    };
    form.oninput = invalidate;
    const health = root.querySelector('[data-health]');
    const retry = root.querySelector('[data-retry]');
    const reason = root.querySelector('[data-reason]');
    const checkButton = form.querySelector('button');
    let lastVerified = '',
      refreshing = false;
    retry.onclick = () => {
      health.focus();
      void refresh();
    };
    async function refresh() {
      if (refreshing) return;
      refreshing = true;
      retry.hidden = true;
      health.dataset.state = reason.dataset.state = 'loading';
      health.textContent = reason.textContent = 'Checking calendar access…';
      bookingReady = false;
      recheck.disabled = checkButton.disabled = true;
      bookButton.disabled = true;
      writeProviders = [];
      root
        .querySelectorAll('[data-buttons] button, [data-bookings] button, [data-write] button')
        .forEach((button) => {
          button.disabled = true;
        });
      try {
        await loadCalendar();
      } catch {
        health.dataset.state = reason.dataset.state = 'error';
        health.textContent =
          'Calendar status unavailable. ' +
          (lastVerified ? 'Last known state: ' + lastVerified : 'No verified status yet.');
        if (checkButton.disabled)
          reason.textContent = 'Calendar access unavailable. Retry calendar status before booking.';
        retry.hidden = false;
      } finally {
        refreshing = false;
      }
    }
    async function loadCalendar() {
      invalidate();
      const [{ providers }, { value }] = await Promise.all([
        call({ action: 'status' }),
        send(user.id, { action: 'status' }, true),
      ]);
      if (
        !Array.isArray(providers) ||
        providers.some(
          (p) =>
            !Object.hasOwn(labels, p.provider) ||
            typeof p.connected !== 'boolean' ||
            typeof p.configured !== 'boolean',
        )
      )
        throw Error();
      zone = value.settings.timezone;
      if (zone) new Intl.DateTimeFormat('en-AU', { timeZone: zone });
      window.dispatchEvent(new CustomEvent('workspace-timezone', { detail: zone }));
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
            status.dataset.state = 'error';
            status.textContent = e.message;
            button.disabled = false;
          }
        };
        buttons.append(button);
      }
      const connected = providers.filter((p) => p.connected);
      recheck.disabled = checkButton.disabled = !zone || !connected.length;
      lastVerified =
        connected.length +
        (connected.length === 1 ? ' calendar connected · ' : ' calendars connected · ') +
        connected.filter((p) => p.writeEnabled === true).length +
        ' with booking access · Verified ' +
        new Date().toLocaleTimeString('en-AU');
      health.dataset.state = connected.length ? 'success' : 'empty';
      health.textContent =
        lastVerified + (connected.length ? '' : '. Connect a calendar to check availability.');
      try {
        await refreshBooking(providers);
        bookingReady = Boolean(zone && writeProviders.length);
        syncBooking();
        reason.dataset.state = bookingReady ? 'success' : 'empty';
        reason.textContent = !zone
          ? 'Save your time zone in Location & costs first.'
          : !writeProviders.length
            ? 'Connect a calendar and enable booking access to book a pickup.'
            : 'Pickup times in ' + zone;
      } catch {
        reason.dataset.state = 'error';
        reason.textContent = 'Could not load pickup bookings. Retry calendar status before booking.';
        retry.hidden = false;
      }
    }
    const bookingRoot = root.querySelector('[data-booking]'),
      bookingForm = root.querySelector('[data-booking-form]'),
      bookingStatus = root.querySelector('[data-booking-status]');
    const bookButton = bookingForm.querySelector('button[type=submit]');
    const draft = pickupDraft(form.elements, bookingForm.elements);
    function syncBooking() {
      bookButton.disabled =
        saving || !bookingReady || !draft.valid(zone) || !bookingForm.elements.confirmed.checked;
    }
    let bookingId = null,
      previousBooking = null,
      requestId = crypto.randomUUID(),
      confirmedAt = null,
      writeProviders = [];
    const resetBooking = () => {
      bookingId = null;
      previousBooking = null;
      requestId = crypto.randomUUID();
      confirmedAt = null;
      bookingForm.reset();
      invalidate();
      bookingRoot.querySelector('[data-form-title]').textContent = 'Book a confirmed pickup';
      bookingForm.querySelector('button[type=submit]').textContent = 'Book pickup';
      bookingForm.querySelector('[data-reset]').hidden = true;
    };
    bookingForm.querySelector('[data-reset]').onclick = resetBooking;
    bookingForm.oninput = (event) => {
      if (draft.isWindowField(event.target.name)) invalidate();
      else if (event.target.name !== 'confirmed') bookingForm.elements.confirmed.checked = false;
      syncBooking();
      requestId = crypto.randomUUID();
      confirmedAt = null;
      bookingStatus.textContent = '';
    };
    const localTime = (iso) => {
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-CA', {
          timeZone: zone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        })
          .formatToParts(new Date(iso))
          .map((p) => [p.type, p.value]),
      );
      return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
    };
    const audit = (reference, when = new Date().toISOString()) => ({
      kind: 'user-confirmed',
      confirmedAt: when,
      ...(reference ? { reference } : {}),
    });
    const priceCents = (value) => {
      if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw Error('Enter an agreed price in dollars and cents.');
      const [a, b = ''] = value.split('.');
      const cents = Number(a) * 100 + Number((b + '00').slice(0, 2));
      if (!Number.isSafeInteger(cents)) throw Error('Price is too large.');
      return cents;
    };
    async function refreshBooking(providers) {
      const controls = bookingRoot.querySelector('[data-write]');
      controls.replaceChildren();
      writeProviders = providers.filter((p) => p.connected && p.writeEnabled === true);
      const select = bookingForm.elements.provider,
        previous = select.value;
      select.replaceChildren(new Option('Choose a calendar', ''));
      for (const provider of providers.filter((p) => p.connected)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent =
          (provider.writeEnabled ? 'Disable' : 'Enable') + ' booking on ' + labels[provider.provider];
        button.onclick = async () => {
          button.disabled = true;
          try {
            const result = await call({
              action: 'calendar_booking_enable',
              provider: provider.provider,
              enabled: !provider.writeEnabled,
            });
            if (result.authorizationUrl) location.assign(result.authorizationUrl);
            else await refresh();
          } catch (error) {
            bookingStatus.dataset.state = 'error';
            bookingStatus.textContent = error.message;
            button.disabled = false;
          }
        };
        controls.append(button);
        if (provider.writeEnabled === true)
          select.add(new Option(labels[provider.provider], provider.provider));
      }
      if ([...select.options].some((option) => option.value === previous)) select.value = previous;

      const container = bookingRoot.querySelector('[data-bookings]');
      const result = await call({ action: 'booking_list' });
      if (!Array.isArray(result.bookings)) throw Error();
      container.replaceChildren();
      if (!result.bookings?.length) {
        container.textContent = 'No recorded pickup bookings.';
        return;
      }
      for (const booking of result.bookings) {
        const row = document.createElement('article');
        row.className = 'integration-panel';
        const title = document.createElement('strong');
        title.textContent = labels[booking.provider] + ' · ' + booking.status;
        const details = document.createElement('p');
        details.textContent =
          new Intl.DateTimeFormat('en-AU', {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone: zone,
          }).formatRange(new Date(booking.start), new Date(booking.end)) +
          ' · ' +
          booking.location +
          ' · A$' +
          (booking.agreedPriceCents / 100).toLocaleString('en-AU', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          });
        row.append(title, details);
        if (booking.status === 'review') {
          const note = document.createElement('p');
          note.textContent = 'Needs review. Check your calendar before making another change.';
          row.append(note);
        }
        if (
          booking.status !== 'cancelled' &&
          booking.status !== 'review' &&
          writeProviders.some((p) => p.provider === booking.provider)
        ) {
          const edit = document.createElement('button');
          edit.type = 'button';
          edit.textContent = 'Reschedule';
          edit.onclick = () => {
            invalidate();
            bookingId = booking.bookingId;
            previousBooking = booking;
            requestId = crypto.randomUUID();
            confirmedAt = null;
            const f = bookingForm.elements;
            f.provider.value = booking.provider;
            f.start.value = localTime(booking.start);
            f.end.value = localTime(booking.end);
            f.location.value = booking.location;
            f.price.value = (booking.agreedPriceCents / 100).toLocaleString('en-AU', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            });
            f.before.value = booking.travelBeforeMinutes;
            f.after.value = booking.travelAfterMinutes;
            f.reminder.value = booking.reminderMinutes;
            f.reference.value = '';
            f.confirmed.checked = false;
            bookingRoot.querySelector('[data-form-title]').textContent = 'Reschedule confirmed pickup';
            bookingForm.querySelector('button[type=submit]').textContent = 'Save reschedule';
            bookingForm.querySelector('[data-reset]').hidden = false;
            draft.useBooking();
            f.start.focus();
            bookingForm.scrollIntoView?.({ block: 'nearest' });
          };
          row.append(edit);
          const cancel = document.createElement('button');
          cancel.type = 'button';
          cancel.textContent = 'Cancel booking';
          cancel.onclick = async () => {
            if (!confirm('Confirm cancellation of this pickup booking?')) return;
            cancel.disabled = true;
            try {
              await call({ action: 'booking_cancel', bookingId: booking.bookingId, evidence: audit() });
              await refresh();
            } catch (error) {
              bookingStatus.dataset.state = 'error';
              bookingStatus.textContent = error.message;
              cancel.disabled = false;
            }
          };
          row.append(cancel);
        }
        container.append(row);
      }
    }
    bookingForm.onsubmit = async (event) => {
      event.preventDefault();
      if (
        saving ||
        !bookingReady ||
        !draft.valid(zone) ||
        !writeProviders.some((p) => p.provider === bookingForm.elements.provider.value)
      )
        return;
      saving = true;
      syncBooking();
      bookingStatus.textContent = '';
      try {
        const f = bookingForm.elements;
        if (!f.confirmed.checked) throw Error('Confirm the pickup agreement first.');
        const start = instant(f.start.value, zone),
          end = instant(f.end.value, zone);
        if (Date.parse(end) <= Date.parse(start)) throw Error('Pickup end must be after its start.');
        const args = {
          action: bookingId ? 'booking_reschedule' : 'booking_create',
          provider: f.provider.value,
          start,
          end,
          location: f.location.value.trim(),
          agreedPriceCents: priceCents(f.price.value.trim()),
          evidence: audit(f.reference.value.trim(), confirmedAt || (confirmedAt = new Date().toISOString())),
          travelBeforeMinutes: Number(f.before.value),
          travelAfterMinutes: Number(f.after.value),
          reminderMinutes: Number(f.reminder.value),
          idempotencyKey: requestId,
        };
        if (!args.location || !args.evidence.reference)
          throw Error('Enter the agreed location and conversation reference.');
        if (bookingId) {
          const oldStart = Date.parse(previousBooking.start) - previousBooking.travelBeforeMinutes * 60000,
            oldEnd = Date.parse(previousBooking.end) + previousBooking.travelAfterMinutes * 60000,
            newStart = Date.parse(start) - args.travelBeforeMinutes * 60000,
            newEnd = Date.parse(end) + args.travelAfterMinutes * 60000;
          if (newStart < oldEnd && newEnd > oldStart)
            throw Error('Choose a new pickup and travel window that does not overlap the old one.');
          args.bookingId = bookingId;
        }
        const result = await call(args);
        resetBooking();
        await refresh();
        bookingStatus.dataset.state = result.status === 'review' ? 'error' : 'success';
        bookingStatus.textContent =
          result.status === 'review'
            ? 'Booking needs review. Check your calendar before retrying.'
            : 'Pickup booking saved. Verify it in your calendar.';
      } catch (error) {
        bookingStatus.dataset.state = 'error';
        bookingStatus.textContent = error.message;
      } finally {
        saving = false;
        syncBooking();
      }
    };
    recheck.onclick = () => {
      for (const field of bookingForm.elements) {
        if (draft.isWindowField(field.name) && !field.reportValidity()) return;
      }
      draft.useBooking();
      form.requestSubmit();
    };
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (checkButton.disabled || saving) return;
      invalidate();
      const current = draft.begin(zone);
      slotStatus.dataset.state = status.dataset.state = 'loading';
      slotStatus.textContent = status.textContent = 'Checking calendars…';
      try {
        const f = form.elements;
        const result = await call({
          action: 'availability',
          start: instant(f.start.value, zone),
          end: instant(f.end.value, zone),
          travelBeforeMinutes: Number(f.before.value),
          travelAfterMinutes: Number(f.after.value),
        });
        if (!draft.current(current, zone)) return;
        if (result.available === true && draft.accept(current, zone)) {
          requestId = crypto.randomUUID();
          confirmedAt = null;
          slotStatus.dataset.state = status.dataset.state = 'success';
          draftLink.hidden = false;
          status.textContent =
            'Free on all connected calendars. Pickup times and travel buffers copied to the draft.';
          slotStatus.textContent =
            'Availability checked in ' + zone + '. Review the details and confirm the agreement.';
          syncBooking();
        } else {
          slotStatus.dataset.state = status.dataset.state = 'error';
          slotStatus.textContent = status.textContent = result.providers?.length
            ? 'Busy or uncertain. Choose another time or review your calendars.'
            : 'Connect a calendar first.';
        }
      } catch (e) {
        if (draft.current(current, zone)) {
          slotStatus.dataset.state = status.dataset.state = 'error';
          slotStatus.textContent = status.textContent = e.message;
        }
      }
    };
    root.tabIndex = -1;
    const destination =
      location.hash === '#bookings' ? bookingRoot : location.hash === '#calendars' ? root : null;
    destination?.focus();
    destination?.scrollIntoView?.();
    await refresh();
  };
})();
