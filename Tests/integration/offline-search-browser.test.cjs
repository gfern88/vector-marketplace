const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { chromium } = require('playwright');
test('actual Linux companion search against intercepted Chromium pages, with no network', async () => {
  const browser = await chromium.launch({
    channel: process.env.VECTOR_CHROME_CHANNEL || undefined,
    headless: true,
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'],
  });
  const context = await browser.newContext({ serviceWorkers: 'block' });
  let markup = '',
    blocked = [];
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith('https://www.facebook.com/marketplace/'))
      return route.fulfill({ status: 200, contentType: 'text/html', body: markup });
    blocked.push(url);
    return route.abort();
  });
  const page = await context.newPage(),
    event = { addListener() {} };
  let now = Date.now(),
    tab = { id: 7, url: 'https://www.facebook.com/marketplace/' };
  const clock = { now: () => (now += 1000) };
  const chrome = {
    storage: { local: { get: async () => ({}), set: async () => {} } },
    runtime: { onMessage: event, onInstalled: event, onStartup: event },
    tabs: {
      onRemoved: event,
      get: async () => tab,
      update: async (_id, { url }) => {
        await page.goto(url);
        tab.url = url;
      },
    },
    scripting: {
      executeScript: async ({ func, args }) => [
        {
          result: await page.evaluate(({ source, args }) => (0, eval)('(' + source + ')')(...args), {
            source: func.toString(),
            args: args || [],
          }),
        },
      ],
    },
  };
  const scope = vm.createContext({
    chrome,
    URL,
    Date: clock,
    setTimeout: (fn) => setImmediate(fn),
    clearTimeout() {},
  });
  vm.runInContext(readFileSync('apps/native-host/linux-extension/background.js', 'utf8'), scope);
  await new Promise((r) => setImmediate(r));
  vm.runInContext('tabId=7;reconnectEnabled=true;ready=true;port={}', scope);
  const area = { name: 'Perth', state: 'WA', postcode: '6000', radiusKm: 35 };
  const search = (enhanced = false) =>
    scope.dispatch({
      method: 'searchMarketplace',
      args: { query: 'desk', area, enhanced },
      expiresAt: now + 60000,
    });
  try {
    markup =
      '<button>Perth WA 6000 · 35 km</button><a href="https://www.facebook.com/marketplace/item/42/?ref=x">$42<br>Desk</a><a href="https://evil.invalid/marketplace/item/7/">Bad</a>';
    await page.goto(tab.url);
    let result = await search();
    assert.equal(result.state, 'completed');
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].url, 'https://www.facebook.com/marketplace/item/42/');
    assert.equal(result.items[0].priceCents, 4200);
    const png = readFileSync('Web/platform/app-192.png').toString('base64');
    markup = markup.replace(
      '$42<br>Desk',
      '<img src="data:image/png;base64,' + png + '">$42<br>Desk<br>Good condition',
    );
    assert.equal((await search()).items[0].photo, undefined);
    const listing = (await search(true)).items[0];
    assert.match(listing.photo, /^data:image\/jpeg;base64,/);
    assert.match(listing.description, /Good condition/);
    markup =
      '<button>Perth WA 6000 · 5 km</button><a href="https://www.facebook.com/marketplace/item/42/">Desk</a>';
    now = Date.now();
    result = await search();
    assert.equal(result.state, 'location');
    assert.equal(result.items, undefined);
    markup = '<input type="password">';
    await page.goto(tab.url);
    now = Date.now();
    result = await search();
    assert.equal(result.state, 'challenge');
    assert.equal(result.items, undefined);
    vm.runInContext('ready=false', scope);
    assert.equal((await search()).state, 'offline');
    assert.deepEqual(blocked, []);
  } finally {
    await context.close();
    await browser.close();
  }
});
