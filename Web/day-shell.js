// Linux shell shares the existing inventory closure and its single save queue.
(() => {
  window.dayIcon = (name) => '<img class="day-icon" alt="" src="icons/' + name + '.svg">';
  window.mountDayShell = (shortcuts) => {
    const nav = $('.mp-nav');
    const main = $('.mp-main');
    const stock = nav.querySelector('[data-view="Stock"]');
    const sales = nav.querySelector('[data-view="Analytics"]');
    const attention = $('#va-nav');
    const agenda = document.createElement('div');
    agenda.id = 'day-page';
    agenda.hidden = true;
    main.prepend(agenda);
    const brand = document.createElement('div');
    brand.className = 'day-brand';
    brand.textContent = 'Marketplace AI';
    const currency = document.createElement('span');
    currency.textContent = 'AUD';
    brand.append(currency);
    const tab = (text) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text;
      button.onclick = () => show(text);
      return button;
    };
    const today = tab('Today');
    const pickups = tab('Pickups');
    const discover = nav.querySelector('[data-view="Discover"]');
    const pages = new Map([
      [today, 'Today'],
      [stock, 'Stock'],
      [pickups, 'Pickups'],
      [sales, 'Analytics'],
    ]);
    function label(button, icon, text) {
      button.innerHTML = window.dayIcon(icon) + text;
      button.classList.add('day-tab');
    }
    label(today, 'calendar-blank', 'Today');
    label(discover, 'magnifying-glass', 'Discover');
    label(stock, 'stack', 'Inventory');
    label(pickups, 'map-pin', 'Pickups');
    label(sales, 'tag', 'Sales');
    for (const old of nav.querySelectorAll(
      '[data-section="Activity"],[data-section="Connections"],[data-section="Pickups"]',
    )) {
      old.hidden = true;
      old.setAttribute('data-linux-unavailable', '');
    }
    nav.prepend(brand, today, discover, stock, pickups, sales, attention);
    const mobile = document.createElement('button');
    mobile.type = 'button';
    mobile.className = 'day-menu';
    mobile.setAttribute('aria-controls', shortcuts.id);
    mobile.setAttribute('aria-label', 'Workspace menu');
    mobile.innerHTML = window.dayIcon('list');
    function menu(open) {
      mobile.setAttribute('aria-expanded', String(open));
      nav.classList.toggle('day-expanded', open);
    }
    menu(false);
    mobile.onclick = () => menu(!nav.classList.contains('day-expanded'));
    nav.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && nav.classList.contains('day-expanded')) {
        menu(false);
        mobile.focus();
      }
    });
    const saved = $('.mp-sample');
    const account = shortcuts.querySelector('a[href="/account/?manage"]');
    if (account) {
      account.innerHTML = window.dayIcon('user-circle') + 'Account';
      shortcuts.append(account);
    }
    saved.setAttribute('role', 'status');
    const browser = shortcuts.querySelector('a[href="/desktop/"]');
    browser.setAttribute('aria-label', 'Open Facebook browser');
    browser.innerHTML = 'Facebook browser' + window.dayIcon('arrow-square-out');
    shortcuts.append(browser, saved);
    nav.prepend(mobile);
    nav.append(shortcuts);
    let page = '';
    const hashes = { Stock: 'inventory', Analytics: 'sales', Today: 'today', Pickups: 'pickups' };
    function sync() {
      for (const [button, id] of pages) {
        const active = id === page && !settings;
        button.setAttribute('aria-pressed', String(active));
        if (active) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
      }
      attention.textContent = attention.textContent.replace(/^⚠\s*/, '');
      if (page === 'Analytics' && !settings) $('#mp-title').textContent = 'Sales';
    }
    function show(next, focus = true, preferred) {
      if (!Object.hasOwn(hashes, next)) return;
      page = next;
      menu(false);
      const isAgenda = next === 'Today' || next === 'Pickups';
      main.classList.toggle('day-active', isAgenda);
      agenda.hidden = !isAgenda;
      if (isAgenda) {
        settings = false;
        attention.setAttribute('aria-pressed', 'false');
        window.renderToday(agenda, page, preferred);
        document.title = page + ' · Marketplace AI';
      } else {
        agenda.replaceChildren();
        navigate(page);
      }
      sync();
      if (location.hash !== '#' + hashes[next]) history.replaceState(null, '', '#' + hashes[next]);
      if (focus) {
        const heading = isAgenda ? agenda.querySelector('h1') : $('#mp-title');
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
        window.scrollTo(0, 0);
      }
    }
    window.openDashboardView = show;
    stock.onclick = () => show('Stock');
    sales.onclick = () => show('Analytics');
    attention.onclick = () => {
      show('Stock', false);
      openAttention();
      sync();
      $('#mp-title').tabIndex = -1;
      $('#mp-title').focus();
    };
    // A stock edit or a travel save can redraw the native dashboard under Today.
    const original = render;
    render = function () {
      original();
      sync();
      if (!agenda.hidden) window.renderToday(agenda, page);
    };
    document.addEventListener('vector-area-saved', () => {
      if (!agenda.hidden) window.renderToday(agenda, page);
    });
    function fromHash() {
      const key = Object.keys(hashes).find((key) => '#' + hashes[key] === location.hash);
      show(key || 'Today', false);
    }
    window.addEventListener('hashchange', fromHash);
    fromHash();
    root.classList.add('day-ready');
  };
})();
