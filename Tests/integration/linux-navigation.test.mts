import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const code = readFileSync(new URL('../../Web/linux.js', import.meta.url), 'utf8');
const markup = `<!doctype html><div id="marketplace-flight-deck">
  <nav class="mp-nav"><button data-view="Discover">Discover</button><button data-view="Stock">Inventory</button>
  <button data-section="Activity">Activity</button><button data-section="Pickups">Pickups</button>
  <button data-section="Connections">Connections</button><button data-view="Selling">Selling</button></nav>
  <div class="mp-autopilot">Sample budget</div><div id="mp-core">Autopilot</div>
  <form id="mp-command"><input name="command"></form>
  <div id="mp-toolbar"><button>Import my listings</button><button id="inv-add">Add inventory</button></div>
</div>`;

function fixture() {
  const dom = new JSDOM(markup, { runScripts: 'outside-only', url: 'http://localhost/' });
  const win = dom.window as typeof dom.window & Record<string, any>;
  win.VECTOR_PLATFORM = true;
  win.VECTOR_WORKSPACE_ID = 'test-workspace';
  let localities: unknown = { settings: {}, place: null };
  let fail = false;
  let draft = false;
  const calls: Record<string, unknown>[] = [];
  win.fetch = async (_url: string, request: { body: string }) => {
    const { args } = JSON.parse(request.body);
    calls.push(args);
    return {
      ok: args.action === 'status' ? !fail : true,
      json: async () => ({
        ok: args.action === 'status' ? !fail : true,
        error: 'Status unavailable',
        value: { ...(localities as object), jobs: [], paused: false },
      }),
    };
  };
  win.openAustralia = () => {
    draft = true;
  };
  win.eval(code);
  win.vectorLinuxReady();
  return {
    win,
    calls,
    close: () => dom.window.close(),
    draft: () => draft,
    fail: () => {
      fail = true;
    },
    place: () => {
      localities = {
        settings: { radiusKm: 25, pickup: false },
        place: { name: 'Perth', state: 'WA', postcode: '6000', postalOnly: false },
      };
    },
    find: (selector: string) => win.document.querySelector(selector) as HTMLElement,
  };
}

test('the Linux navigation bypasses the legacy workflow and survives dynamic controls', async () => {
  const f = fixture();
  try {
    let legacy = 0;
    const discover = f.find('[data-view="Discover"]');
    discover.onclick = () => {
      legacy++;
    };
    discover.focus();
    discover.click();
    await setImmediate();
    assert.ok(f.find('#vector-worker'));
    assert.equal(legacy, 0);
    const close = new f.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    f.find('#vector-worker [data-close]').dispatchEvent(close);
    assert.equal(f.win.document.activeElement, discover);
    assert.equal(f.find('#vector-worker'), null);
    assert.equal(f.find('.mp-autopilot').hidden, true);
    assert.equal(f.find('#inv-add').hidden, false);

    const rerendered = f.win.document.createElement('button');
    rerendered.textContent = 'Sync conversations';
    rerendered.id = 'native-sync';
    rerendered.onclick = () => {
      legacy++;
    };
    f.find('#mp-toolbar').append(rerendered);
    await setImmediate();
    assert.equal(rerendered.hidden, true);
    rerendered.click();
    assert.equal(legacy, 0);

    const command = f.find('#mp-command');
    command.onsubmit = () => {
      legacy++;
    };
    command.dispatchEvent(new f.win.Event('submit', { bubbles: true, cancelable: true }));
    assert.equal(legacy, 0);
  } finally {
    f.close();
  }
});

test('queue fails closed on missing or failed area status and provides a direct setup action', async () => {
  const f = fixture();
  try {
    const start = () => f.find('#vector-linux-preview [data-linux-search]').click();
    const submit = () => f.find('#vector-worker button[type=submit]') as HTMLButtonElement;
    start();
    assert.equal(submit().disabled, true);
    await setImmediate();
    assert.equal(submit().disabled, true);
    assert.match(f.find('[data-area]').textContent || '', /not configured/);
    f.find('#vector-worker [data-setup]').click();
    assert.equal(f.draft(), true);
    assert.equal(f.find('#vector-worker'), null);

    f.place();
    start();
    await setImmediate();
    assert.equal(submit().disabled, false);
    assert.match(
      f.find('[data-area]').textContent || '',
      /Perth, WA 6000 · 25 km · Local pickup unavailable/,
    );
    (f.find('[name=query]') as HTMLInputElement).value = 'Desk';
    (f.find('[name=consent]') as HTMLInputElement).checked = true;
    submit().click();
    await setImmediate();
    assert.equal(f.calls.filter((call) => call.action === 'enqueue').length, 1);

    f.find('#vector-worker [data-close]').click();
    f.fail();
    start();
    await setImmediate();
    assert.equal(submit().disabled, true);
    assert.match(f.find('[data-status]').textContent || '', /unavailable/);
  } finally {
    f.close();
  }
});
