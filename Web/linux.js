// Browser-hosted Linux preview. This adapter deliberately exposes no automation.
(() => {
  'use strict';
  window.VECTOR_LINUX_PREVIEW = true;
  let revision = null, conflict = false, saveChain = Promise.resolve();
  const allowed = new Set(['load', 'save', 'backup', 'export', 'runtimeStatus', 'chromeStatus']);
  const deliver = response => window.vectorReceive(response);
  async function request(message) {
    if (!allowed.has(message.method)) throw Error('This action is unavailable in the Linux preview.');
    if (message.method === 'save' && (conflict || !Number.isInteger(revision)))
      throw Error('The workspace changed elsewhere. Reload this page before saving.');
    const body = {id: message.id, method: message.method, args: message.args || {}};
    if (message.method === 'save') body.revision = revision;
    const response = await fetch('/api/v1/bridge', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)
    });
    const result = await response.json();
    if (response.status === 409) conflict = true;
    if (!response.ok || !result.ok) throw Error(result.error || 'Local service request failed.');
    if ((message.method === 'load' || message.method === 'save') && !Number.isInteger(result.revision))
      throw Error('Local service did not return a workspace revision.');
    if (message.method === 'load' || message.method === 'save') revision = result.revision;
    if (message.method === 'export' && result.value?.saved && typeof result.value.text === 'string') {
      const url = URL.createObjectURL(new Blob([result.value.text], {type:'application/json'}));
      const link = document.createElement('a'); link.href = url; link.download = 'marketplace-ai-backup.json'; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return result.value;
  }
  window.webkit = window.webkit || {};
  window.webkit.messageHandlers = window.webkit.messageHandlers || {};
  window.webkit.messageHandlers.vector = {postMessage(message) {
    const run = () => request(message);
    const pending = message.method === 'save' ? (saveChain = saveChain.catch(() => {}).then(run)) : run();
    pending.then(value => deliver({id:message.id, ok:true, value}), error => deliver({id:message.id, ok:false, error:String(error.message || error)}));
  }};
  window.vectorLinuxReady = () => {
    const notice = document.createElement('div');
    notice.setAttribute('role', 'status');
    notice.id = 'vector-linux-preview';
    notice.append('Linux local preview · Inventory is available. AI and Marketplace automation are disconnected. ');
    const browserLink = document.createElement('a');
    browserLink.href = '/desktop/'; browserLink.textContent = 'Open Facebook browser';
    browserLink.style.color = '#a6fff2'; browserLink.style.fontWeight = '600';
    notice.append(browserLink);
    Object.assign(notice.style, {position:'sticky',top:'0',zIndex:'9999',padding:'9px 16px',background:'#183442',color:'#fff',font:'14px system-ui',textAlign:'center'});
    document.body.prepend(notice);
    const localize = () => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (['SCRIPT','STYLE'].includes(node.parentElement?.tagName)) continue;
        node.data = node.data.replace(/on this Mac/gi, 'in this local preview').replace(/this Mac/gi, 'this computer');
      }
    };
    localize();
    new MutationObserver(localize).observe(document.body, {childList:true, subtree:true});
    const status = document.querySelector('.mp-sample');
    if (status) status.textContent = 'Local preview';
  };
})();
