// Browser-hosted Linux preview. This adapter deliberately exposes no automation.
(() => {
  'use strict';
  window.VECTOR_LINUX_PREVIEW = true;
  const logoutKey = 'vector-platform-logout';
  if (window.VECTOR_PLATFORM) {
    // Clear stale inventory after remote suspension, session expiry or an account switch.
    async function verifyWorkspace() {
      try {
        const response = await fetch('/api/v1/workspace', {cache:'no-store'});
        const workspace = response.ok ? await response.json() : null;
        if ([401,403].includes(response.status) || (workspace &&
            (workspace.id !== window.VECTOR_WORKSPACE_ID || workspace.state !== 'running'))) {
          document.body.replaceChildren();
          location.replace('/account/');
        }
      } catch { /* Retry on the next interval if the host is briefly unavailable. */ }
    }
    setInterval(verifyWorkspace, 10000);
    window.addEventListener('pageshow', event => { if (event.persisted) void verifyWorkspace(); });
    window.addEventListener('storage', event => {
      if (event.key === logoutKey && event.newValue) {
        document.body.replaceChildren();
        window.location.replace('/account/');
      }
    });
  }
  let revision = null, conflict = false, saveChain = Promise.resolve();
  const allowed = new Set(['load', 'save', 'backup', 'export', 'runtimeStatus', 'chromeStatus']);
  const deliver = response => window.vectorReceive(response);
  async function request(message) {
    if (!allowed.has(message.method)) throw Error('This action is unavailable in the Linux preview.');
    if (message.method === 'save' && (conflict || !Number.isInteger(revision)))
      throw Error('The workspace changed elsewhere. Reload this page before saving.');
    const body = {id: message.id, method: message.method, args: message.args || {}};
    if (message.method === 'save') body.revision = revision;
    const headers = {'Content-Type': 'application/json'};
    if (window.VECTOR_PLATFORM) {
      if (typeof window.VECTOR_WORKSPACE_ID !== 'string' || !window.VECTOR_WORKSPACE_ID) throw Error('Workspace identity is unavailable. Reload this page.');
      headers['X-Vector-Workspace'] = window.VECTOR_WORKSPACE_ID;
    }
    const response = await fetch('/api/v1/bridge', {
      method: 'POST', headers, body: JSON.stringify(body)
    });
    if (window.VECTOR_PLATFORM && (response.status === 401 || response.status === 403)) {
      window.location.replace('/account/');
      throw Error('Your session or workspace has changed. Sign in again.');
    }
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
    notice.append(window.VECTOR_PLATFORM ? 'Your workspace · AI and Marketplace automation are disconnected. ' : 'Linux local preview · Inventory is available. AI and Marketplace automation are disconnected. ');
    const browserLink = document.createElement('a');
    browserLink.href = '/desktop/'; browserLink.textContent = 'Open Facebook browser';
    browserLink.style.color = '#a6fff2'; browserLink.style.fontWeight = '600';
    notice.append(browserLink);
    if (window.VECTOR_PLATFORM) {
      const account = document.createElement('a'); account.href = '/account/?manage'; account.textContent = 'Account';
      Object.assign(account.style, {color:'#a6fff2',fontWeight:'600',marginLeft:'18px'}); notice.append(account);
      const logout = document.createElement('button'); logout.type = 'button'; logout.textContent = 'Sign out';
      Object.assign(logout.style, {marginLeft:'18px',border:'1px solid #76cfc9',borderRadius:'5px',padding:'5px 10px',background:'transparent',color:'#fff',cursor:'pointer'});
      logout.onclick = async () => { logout.disabled = true; try {
        const response = await fetch('/api/v1/auth/logout', {method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
        if (!response.ok && response.status !== 401) throw Error('Could not sign out. Try again.');
        try { localStorage.setItem(logoutKey, String(Date.now()) + Math.random()); } catch {}
        document.body.replaceChildren();
        window.location.replace('/account/');
      } catch (error) { logout.disabled = false; alert(error.message); } };
      notice.append(logout);
    }
    Object.assign(notice.style, {position:'sticky',top:'0',zIndex:'9999',padding:'9px 16px',background:'#183442',color:'#fff',font:'14px system-ui',textAlign:'center'});
    document.body.prepend(notice);
    const status = document.querySelector('.mp-sample');
    if (status) status.textContent = 'Local preview';
  };
})();
