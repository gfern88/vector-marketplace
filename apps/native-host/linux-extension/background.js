'use strict';
let port = null,
  ready = false,
  tabId = null,
  chain = Promise.resolve(),
  reconnectEnabled = false,
  reconnectTimer = null,
  retryDelay = 1000;
const allowed = (value) => {
  try {
    const u = new URL(value);
    return (
      u.protocol === 'https:' &&
      ['www.facebook.com', 'facebook.com', 'm.facebook.com'].includes(u.hostname) &&
      (u.pathname === '/marketplace' || u.pathname.startsWith('/marketplace/'))
    );
  } catch {
    return false;
  }
};
async function updateStatus(message) {
  await chrome.storage.local.set({ status: message, connected: ready });
  await chrome.action.setBadgeText({ text: ready ? 'ON' : '' });
}
function scheduleReconnect() {
  if (!reconnectEnabled) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, retryDelay);
  retryDelay = Math.min(30000, retryDelay * 2);
  chrome.alarms?.create('vector-reconnect', { delayInMinutes: 0.5 });
}
function lostConnection(p) {
  if (port !== p) return;
  port = null;
  ready = false;
  updateStatus(reconnectEnabled ? 'Reconnecting to Marketplace AI…' : 'Disconnected');
  scheduleReconnect();
}
function connect() {
  if (port || !reconnectEnabled) return;
  let p;
  try {
    p = chrome.runtime.connectNative('com.vector.marketplace');
  } catch (e) {
    updateStatus('Waiting for Marketplace AI');
    scheduleReconnect();
    return;
  }
  port = p;
  p.onMessage.addListener((m) => {
    if (port !== p) return;
    if (m.event === 'ready') {
      ready = true;
      retryDelay = 1000;
      clearTimeout(reconnectTimer);
      chrome.alarms?.clear('vector-reconnect');
      updateStatus('Connected to Marketplace AI');
      return;
    }
    if (m.event === 'unavailable') {
      lostConnection(p);
      p.disconnect();
      return;
    }
    if (!m.id) return;
    const handle = async () => {
      if (port !== p) return;
      if (Date.now() > m.expiresAt) {
        p.postMessage({
          id: m.id,
          ok: false,
          error: 'Browser request expired before execution. No action was taken.',
        });
        return;
      }
      try {
        const value = await dispatch(m);
        if (port === p) p.postMessage({ id: m.id, ok: true, value });
      } catch (e) {
        if (port === p) p.postMessage({ id: m.id, ok: false, error: e.message });
      }
    };
    if (m.method === 'status') void handle();
    else chain = chain.then(handle);
  });
  p.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    lostConnection(p);
  });
  p.postMessage({ event: 'hello', version: chrome.runtime.getManifest().version });
}
async function restoreConnection() {
  const s = await chrome.storage.local.get(['reconnectEnabled', 'marketplaceTabId']);
  reconnectEnabled = s.reconnectEnabled === true;
  tabId = s.marketplaceTabId ?? null;
  if (reconnectEnabled) connect();
}
chrome.alarms?.onAlarm.addListener((a) => {
  if (a.name === 'vector-reconnect') connect();
});
restoreConnection();
async function openMarketplace() {
  const tab = await chrome.tabs.create({ url: 'https://www.facebook.com/marketplace/', active: true });
  tabId = tab.id;
  await chrome.storage.local.set({ marketplaceTabId: tabId });
}
async function target() {
  const tab = tabId === null ? null : await chrome.tabs.get(tabId);
  if (!allowed(tab?.url)) throw Error('Open Marketplace first.');
  return tab;
}
function challenge(url) {
  try {
    return /\/(login|checkpoint|recover|two_factor|security|challenge)/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

// Runs in the isolated extension world. Validate the document again at read time.
function readCards(expected, area) {
  if (document.querySelector('input[type=password],input[autocomplete="one-time-code"]'))
    return { state: 'challenge' };
  if (location.href !== expected || document.readyState === 'loading') return { state: 'waiting' };
  // Require one visible filter control with the selected locality, mailing
  // state or postcode, and exact kilometre radius. Do not use listing text.
  const words = (value) =>
    value
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  const matches = [...document.querySelectorAll('button,[role="button"]')].some((control) => {
    if (!control.getClientRects().length) return false;
    const text = (control.innerText || control.getAttribute('aria-label') || '').trim();
    const distance = text.match(/(?:^|[^\d.,])([0-9]+)\s*(?:km|kilometres?)\b/i);
    if (!distance || Number(distance[1]) !== area.radiusKm) return false;
    const label = words(text.split(distance[0])[0]);
    if (label.match(/\b\d{4}\b/g)?.some((code) => code !== area.postcode)) return false;
    const name = words(area.name);
    return [words(area.state), area.postcode].some((region) =>
      [name + ' ' + region, 'location ' + name + ' ' + region, 'search location ' + name + ' ' + region].some(
        (prefix) => label === prefix || label.startsWith(prefix + ' '),
      ),
    );
  });
  if (!matches) return { state: 'location' };
  const items = [],
    seen = new Set();
  for (const a of document.querySelectorAll('a[href*="/marketplace/item/"]')) {
    const href = a.href.match(/^https:\/\/www\.facebook\.com\/marketplace\/item\/(\d+)\/?(?:[?#].*)?$/);
    if (!href || seen.has(href[1])) continue;
    const lines = (a.innerText || a.getAttribute('aria-label') || '').trim().split('\n');
    const title = (
      lines.find((line) => line.trim() && !/^(?:A?\$[0-9,.]+|Free)$/i.test(line.trim())) || lines[0]
    )
      .trim()
      .slice(0, 160);
    if (!title || !a.getClientRects().length) continue;
    seen.add(href[1]);
    const price = lines
      .map((x) => x.trim().replaceAll(',', ''))
      .find((x) => /^(?:A?\$\d+(?:\.\d{1,2})?|Free)$/i.test(x));
    const priceCents = price
      ? Math.round(Number(price.replace(/^A?\$/i, '').replace(/^free$/i, '0')) * 100)
      : null;
    const description = lines
      .map((x) => x.trim())
      .filter((line) => line && line !== title && line.replaceAll(',', '') !== price)
      .join(' · ')
      .replace(/https?:\/\/\S+/gi, '')
      .slice(0, 360);
    items.push({
      title,
      ...(description ? { description } : {}),
      ...(priceCents != null ? { priceCents } : {}),
      url: 'https://www.facebook.com/marketplace/item/' + href[1] + '/',
    });
    if (items.length >= 50) break;
  }

  if (items.length || /no results found|no listings found/i.test(document.body?.innerText || ''))
    return { state: 'completed', items };
  return { state: 'waiting' };
}

// Recheck the active document. Only thumbnail pixels from visible listing cards
// leave Chromium. Never relay source URLs, query parameters or browser credentials.
async function readPhotos(expected, urls) {
  if (
    location.href !== expected ||
    document.querySelector('input[type=password],input[autocomplete="one-time-code"]')
  )
    return [];
  const links = [...document.querySelectorAll('a[href*="/marketplace/item/"]')];
  return Promise.all(
    urls.map(async (url) => {
      const link = links.find(
        (a) => a.href.split(/[?#]/)[0].replace(/\/?$/, '/') === url && a.getClientRects().length,
      );
      const image = link?.querySelector('img');
      if (!image?.naturalWidth || !image.getClientRects().length) return null;
      function encode(img) {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 384 / Math.max(img.naturalWidth, img.naturalHeight));
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL('image/jpeg', 0.72);
        return data.length <= 85000 ? data : null;
      }
      try {
        return encode(image);
      } catch {}
      try {
        const src = new URL(image.currentSrc || image.src);
        if (
          src.protocol !== 'https:' ||
          !src.hostname.endsWith('.fbcdn.net') ||
          src.username ||
          src.password ||
          src.port
        )
          return null;
        const copy = new Image();
        copy.crossOrigin = 'anonymous';
        copy.referrerPolicy = 'no-referrer';
        copy.src = src.href;
        await Promise.race([copy.decode(), new Promise((_, reject) => setTimeout(reject, 2500))]);
        return encode(copy);
      } catch {
        return null;
      }
    }),
  );
}

async function dispatch(m) {
  if (!ready || !reconnectEnabled) return { state: 'offline' };
  if (m.method === 'status') {
    const tabConnected = await target().then(
      () => true,
      () => false,
    );
    return {
      connected: true,
      tabConnected,
      version: chrome.runtime.getManifest().version,
      protocol: 1,
      readiness: 'find-only',
    };
  }
  if (m.method !== 'searchMarketplace') throw Error('Unsupported command.');
  const query = m.args?.query;
  if (typeof query !== 'string' || !query.trim() || query.length > 120) return { state: 'failed' };
  const area = m.args?.area;
  if (!area?.name || !area.state || !area.postcode || !Number.isInteger(area.radiusKm))
    return { state: 'location' };
  const session = port,
    id = tabId;
  if (id === null) return { state: 'offline' };
  const connected = () => ready && reconnectEnabled && session === port && id === tabId;
  const expected = 'https://www.facebook.com/marketplace/search/?query=' + encodeURIComponent(query);
  const deadline = Date.now() + 20000;
  try {
    const tab = await chrome.tabs.get(id);
    if (challenge(tab.url) || challenge(tab.pendingUrl)) return { state: 'challenge' };
    if (!connected() || !allowed(tab.url) || tab.pendingUrl) return { state: 'offline' };
    const [check] = await chrome.scripting.executeScript({
      target: { tabId: id },
      args: [tab.url],
      func: (url) =>
        location.href !== url ||
        Boolean(document.querySelector('input[type=password],input[autocomplete="one-time-code"]')),
    });
    if (!connected()) return { state: 'offline' };
    if (check?.result !== false) return { state: 'challenge' };
    if (Date.now() > m.expiresAt) return { state: 'failed' };
    await chrome.tabs.update(id, { url: expected });
    let mismatch = false;
    while (connected() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      const current = await chrome.tabs.get(id);
      if (!connected()) return { state: 'offline' };
      if (challenge(current.url) || challenge(current.pendingUrl)) return { state: 'challenge' };
      if (current.pendingUrl || current.url !== expected) continue;
      const [read] = await chrome.scripting.executeScript({
        target: { tabId: id },
        func: readCards,
        args: [expected, area],
      });
      if (!connected()) return { state: 'offline' };
      if (read?.result?.state === 'location') {
        mismatch = true;
        continue;
      }
      if (read?.result?.state === 'completed' && m.args.enhanced === true && read.result.items?.length) {
        const selected = read.result.items.slice(0, 3);
        const [images] = await chrome.scripting
          .executeScript({
            target: { tabId: id },
            func: readPhotos,
            args: [expected, selected.map((x) => x.url)],
          })
          .catch(() => []);
        if (!connected()) return { state: 'offline' };
        selected.forEach((item, index) => {
          if (images?.result?.[index]) item.photo = images.result[index];
        });
      }
      if (read?.result?.state && read.result.state !== 'waiting') return read.result;
    }
    return { state: mismatch ? 'location' : 'failed' };
  } catch {
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (!tab || !connected()) return { state: 'offline' };
    return { state: challenge(tab.url) ? 'challenge' : 'failed' };
  }
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('popup.html')) return;
  if (m.action === 'status') {
    target()
      .then(() => reply({ connected: ready, tabConnected: true }))
      .catch(() => reply({ connected: ready, tabConnected: false }));
    return true;
  }
  if (m.action === 'connect') {
    reconnectEnabled = true;
    chrome.storage.local.set({ reconnectEnabled: true });
    connect();
    openMarketplace()
      .then(() => reply({ ok: true }))
      .catch((e) => reply({ error: e.message }));
    return true;
  }
  if (m.action === 'disconnect') {
    reconnectEnabled = false;
    clearTimeout(reconnectTimer);
    chrome.alarms?.clear('vector-reconnect');
    chrome.storage.local.set({ reconnectEnabled: false });
    const p = port;
    port = null;
    ready = false;
    p?.disconnect();
    updateStatus('Disconnected');
    reply({ ok: true });
  }
});
chrome.tabs.onRemoved.addListener((id) => {
  if (id === tabId) {
    tabId = null;
    chrome.storage.local.set({ marketplaceTabId: null });
  }
});
chrome.runtime.onStartup.addListener(restoreConnection);
chrome.runtime.onInstalled.addListener(restoreConnection);
