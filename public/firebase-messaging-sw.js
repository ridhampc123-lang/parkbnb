/* eslint-disable no-undef */
// ParkBnB Firebase Cloud Messaging Background Service Worker
// Strictly handles FCM Web Push & Notification Click routing — zero private caching.

importScripts('https://www.gstatic.com/firebasejs/11.0.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/11.0.2/firebase-messaging-compat.js');

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function resolveSwFirebaseConfig() {
  try {
    const params = new URL(self.location.href).searchParams;
    const apiKey = params.get('apiKey');
    const authDomain = params.get('authDomain');
    const projectId = params.get('projectId');
    const storageBucket = params.get('storageBucket');
    const messagingSenderId = params.get('messagingSenderId');
    const appId = params.get('appId');

    if (apiKey && projectId && messagingSenderId && appId) {
      return { apiKey, authDomain, projectId, storageBucket, messagingSenderId, appId };
    }
  } catch {
    // Ignore malformed query
  }
  return null;
}

const swConfig = resolveSwFirebaseConfig();
if (swConfig && !firebase.apps.length) {
  firebase.initializeApp(swConfig);
  const messaging = firebase.messaging();

  messaging.onBackgroundMessage((payload) => {
    // When FCM sends a data-only background message, display OS notification
    if (payload && !payload.notification) {
      const title = payload.data?.title || 'ParkBnB Update';
      const body = payload.data?.body || 'You have a new parking update.';
      const link = payload.data?.link || '/account/notifications';
      self.registration.showNotification(title, {
        body,
        icon: '/icons/icon-192.svg',
        badge: '/icon.svg',
        data: { link },
      });
    }
  });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const rawLink =
    event.notification?.data?.FCM_MSG?.data?.link ||
    event.notification?.data?.link ||
    '/account/notifications';

  const safePath = typeof rawLink === 'string' && rawLink.startsWith('/') ? rawLink : '/account/notifications';
  const targetUrl = new URL(safePath, self.location.origin).toString();

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          if ('navigate' in client) {
            return client.navigate(targetUrl);
          }
          return client;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
