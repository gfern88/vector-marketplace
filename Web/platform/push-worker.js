self.addEventListener('push', (event) => {
  const { test, fresh, drops } = event.data.json();
  const body = test
    ? 'Notifications are working on this device.'
    : [
        fresh && fresh + ' new listing' + (fresh === 1 ? '' : 's'),
        drops && drops + ' price drop' + (drops === 1 ? '' : 's'),
      ]
        .filter(Boolean)
        .join(' · ');
  event.waitUntil(
    self.registration.showNotification('Marketplace AI', {
      body,
      icon: '/account/app-icon.svg',
      tag: test ? 'test' : 'listings',
    }),
  );
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/?discover=1'));
});
