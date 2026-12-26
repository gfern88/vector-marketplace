window.setupAlerts = async (user) => {
  const box = document.getElementById('alerts'),
    message = box.querySelector('p'),
    toggle = box.querySelector('[data-toggle]'),
    test = box.querySelector('[data-test]');
  box.hidden = false;
  if (
    !window.isSecureContext ||
    !('serviceWorker' in navigator) ||
    !window.PushManager ||
    !window.Notification
  ) {
    message.textContent =
      'On iPhone, add this site to your Home Screen, open the installed app and enable alerts. Other devices need a browser with Web Push.';
    return;
  }
  let sub,
    enabled = false;
  async function call(action) {
    const res = await fetch('/api/v1/alerts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Vector-Workspace': user.id },
      body: JSON.stringify({
        action,
        endpoint: sub?.endpoint,
        subscription: action === 'enable' ? sub : undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw Error(data.error || 'Unable to update alerts.');
    return data;
  }
  function draw() {
    toggle.textContent = enabled ? 'Disable on this device' : 'Enable on this device';
    toggle.disabled = false;
    test.hidden = !enabled;
    message.textContent = enabled
      ? 'New listings and price drops are enabled on this device.'
      : 'Get alerts for new listings and price drops after searches. Your lock screen shows counts only.';
  }
  try {
    await navigator.serviceWorker.register('/push-worker.js', { scope: '/' });
    const { pushManager } = await navigator.serviceWorker.ready;
    sub = await pushManager.getSubscription();
    const status = await call('status');
    enabled = status.enabled;
    draw();
    toggle.onclick = async () => {
      toggle.disabled = test.disabled = true;
      try {
        if (enabled) {
          await call('disable');
          enabled = false;
          await sub.unsubscribe();
          sub = null;
        } else {
          if ((await Notification.requestPermission()) !== 'granted')
            throw Error('Allow notifications in your device settings.');
          if (sub) await sub.unsubscribe();
          sub = await pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: status.publicKey,
          });
          await call('enable');
          enabled = true;
        }
        draw();
      } catch (e) {
        draw();
        message.textContent = e.message;
      } finally {
        toggle.disabled = test.disabled = false;
      }
    };
    test.onclick = async () => {
      test.disabled = true;
      try {
        await call('test');
        message.textContent = 'Test sent. Check this device’s notifications.';
      } catch (e) {
        message.textContent = e.message;
      } finally {
        test.disabled = false;
      }
    };
  } catch {
    message.textContent = 'Could not check alerts. Reload to try again.';
  }
};
