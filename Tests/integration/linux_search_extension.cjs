const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const source = readFileSync('apps/native-host/linux-extension/background.js', 'utf8');

// Execute the actual extension worker with synthetic tabs and isolated content.
async function fixture({ redirect, login = false } = {}) {
  const event = { addListener() {} };
  const history = [];
  const location = { href: 'https://www.facebook.com/marketplace/' };
  const tab = { id: 7, url: location.href };
  const card = (href, visible = true) => ({
    href,
    innerText: '$42\nDesk\nPerth',
    getClientRects: () => (visible ? [{}] : []),
  });
  const link = 'https://www.facebook.com/marketplace/item/42/';
  const area = { name: 'Darwin', state: 'NT', postcode: '0800', radiusKm: 35 };
  const document = {
    readyState: 'complete',
    querySelector: () => (login ? {} : null),
    querySelectorAll: (selector) =>
      selector.startsWith('button')
        ? [{ innerText: 'Darwin, NT 0800 · 35 km', getClientRects: () => [{}] }]
        : [
            card(link + '?ref=fixture'),
            card(link),
            card(link.replace('42', '43'), false),
            card('https://other.invalid/marketplace/item/44/'),
          ],
  };
  const chrome = {
    storage: { local: { get: async () => ({}), set: async () => {} } },
    runtime: { onMessage: event, onInstalled: event, onStartup: event },
    tabs: {
      onRemoved: event,
      get: async () => tab,
      update: async (id, { url }) => {
        assert.equal(id, 7);
        history.push(url);
        tab.url = redirect || url;
        location.href = tab.url;
      },
    },
    scripting: { executeScript: async ({ func, args }) => [{ result: func(...args) }] },
  };
  const context = vm.createContext({ chrome, location, document, URL, setTimeout: setImmediate });
  vm.runInContext(source, context);
  await new Promise((resolve) => setImmediate(resolve));
  const send = (method = 'searchMarketplace') =>
    context.dispatch({ method, args: { query: 'desk & chair', area }, expiresAt: Date.now() + 5000 });
  assert.equal((await send()).state, 'offline');
  vm.runInContext('tabId=7;reconnectEnabled=true;ready=true;port={}', context);
  return { history, send, read: (expected) => context.readCards(location.href, { ...area, ...expected }) };
}

test('Linux companion has a fixed search destination and returns visible canonical links only', async () => {
  const { history, send } = await fixture();
  for (const method of ['action', 'open', 'photo', 'send', 'publish']) await assert.rejects(send(method));
  const result = await send();
  assert.deepEqual(history, ['https://www.facebook.com/marketplace/search/?query=desk%20%26%20chair']);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    state: 'completed',
    items: [
      {
        title: 'Desk',
        description: 'Perth',
        priceCents: 4200,
        url: 'https://www.facebook.com/marketplace/item/42/',
      },
    ],
  });
  assert.doesNotMatch(readFileSync('Extension/background.js', 'utf8'), /searchMarketplace/);
});

test('login forms and challenge redirects require manual intervention', async () => {
  for (const options of [{ login: true }, { redirect: 'https://www.facebook.com/checkpoint/' }]) {
    const { send } = await fixture(options);
    assert.equal((await send()).state, 'challenge');
  }
});

test('a stale Marketplace area or radius cannot return cards', async () => {
  const { read } = await fixture();
  for (const wrong of [{ radiusKm: 5 }, { name: 'Darwin City' }, { state: 'WA' }, { postcode: '0801' }]) {
    const result = read(wrong);
    assert.equal(result.state, 'location');
    assert.equal(result.items, undefined);
  }
});
