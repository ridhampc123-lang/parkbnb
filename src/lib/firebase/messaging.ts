'use client';

import {
  getMessaging,
  getToken,
  isSupported,
  onMessage,
  deleteToken,
  type MessagePayload,
  type Messaging,
} from 'firebase/messaging';
import {
  firebaseConfig,
  getFirebaseApp,
  getFirebaseVapidKey,
  isFirebaseConfigured,
} from './client';

const LOCAL_FCM_TOKEN_KEY = 'parkbnb_fcm_token_v1';

export type PushEnableResult =
  | { ok: true; token: string }
  | {
      ok: false;
      reason:
        | 'INSECURE_CONTEXT'
        | 'UNSUPPORTED_BROWSER'
        | 'FIREBASE_NOT_CONFIGURED'
        | 'VAPID_KEY_MISSING'
        | 'PERMISSION_DENIED'
        | 'PERMISSION_DISMISSED'
        | 'TOKEN_FAILED'
        | 'SERVER_REGISTER_FAILED';
      message: string;
    };

function detectDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Web Browser';
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'Android Browser';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS Safari/Browser';
  if (/Edg\//i.test(ua)) return 'Desktop Edge';
  if (/Chrome\//i.test(ua)) return 'Desktop Chrome';
  if (/Firefox\//i.test(ua)) return 'Desktop Firefox';
  if (/Safari\//i.test(ua)) return 'Desktop Safari';
  return 'Web Browser';
}

function buildServiceWorkerUrl(): string {
  const params = new URLSearchParams();
  if (firebaseConfig.apiKey) params.set('apiKey', String(firebaseConfig.apiKey));
  if (firebaseConfig.authDomain) params.set('authDomain', String(firebaseConfig.authDomain));
  if (firebaseConfig.projectId) params.set('projectId', String(firebaseConfig.projectId));
  if (firebaseConfig.storageBucket) params.set('storageBucket', String(firebaseConfig.storageBucket));
  if (firebaseConfig.messagingSenderId) params.set('messagingSenderId', String(firebaseConfig.messagingSenderId));
  if (firebaseConfig.appId) params.set('appId', String(firebaseConfig.appId));
  return `/firebase-messaging-sw.js?${params.toString()}`;
}

async function getMessagingInstance(): Promise<Messaging | null> {
  if (typeof window === 'undefined') return null;
  if (!isFirebaseConfigured()) return null;
  const supported = await isSupported().catch(() => false);
  if (!supported) return null;
  const app = getFirebaseApp();
  if (!app) return null;
  return getMessaging(app);
}

/**
 * Checks browser eligibility, requests notification permission if needed,
 * registers /firebase-messaging-sw.js, obtains an FCM Web Push token, and persists it server-side.
 */
export async function enableBrowserPushNotifications(opts?: {
  promptIfDefault?: boolean;
}): Promise<PushEnableResult> {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return {
      ok: false,
      reason: 'UNSUPPORTED_BROWSER',
      message: 'This browser does not support Web Push notifications.',
    };
  }

  if (!window.isSecureContext) {
    return {
      ok: false,
      reason: 'INSECURE_CONTEXT',
      message: 'Push notifications require HTTPS (or localhost during local development).',
    };
  }

  if (!isFirebaseConfigured()) {
    return {
      ok: false,
      reason: 'FIREBASE_NOT_CONFIGURED',
      message: 'Firebase Web SDK environment variables are incomplete.',
    };
  }

  const vapidKey = getFirebaseVapidKey();
  if (!vapidKey) {
    return {
      ok: false,
      reason: 'VAPID_KEY_MISSING',
      message: 'NEXT_PUBLIC_FIREBASE_VAPID_KEY is missing in environment configuration.',
    };
  }

  const supported = await isSupported().catch(() => false);
  if (!supported || !('serviceWorker' in navigator)) {
    return {
      ok: false,
      reason: 'UNSUPPORTED_BROWSER',
      message: 'Firebase Cloud Messaging is not supported in this browser or private mode.',
    };
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    if (opts?.promptIfDefault === false) {
      return {
        ok: false,
        reason: 'PERMISSION_DISMISSED',
        message: 'Notification permission has not been granted yet.',
      };
    }
    permission = await Notification.requestPermission();
  }

  if (permission === 'denied') {
    return {
      ok: false,
      reason: 'PERMISSION_DENIED',
      message: 'Notifications are blocked in your browser site settings. Allow notifications for this site to receive alerts.',
    };
  }

  if (permission !== 'granted') {
    return {
      ok: false,
      reason: 'PERMISSION_DISMISSED',
      message: 'Notification permission request was dismissed.',
    };
  }

  try {
    // Use Firebase's dedicated push scope so /sw.js (PWA shell at scope '/') can NEVER overwrite
    // or evict /firebase-messaging-sw.js and silently drop background mobile push notifications.
    const registration = await navigator.serviceWorker.register(buildServiceWorkerUrl(), {
      scope: '/firebase-cloud-messaging-push-scope',
    });
    const messaging = await getMessagingInstance();
    if (!messaging) {
      return {
        ok: false,
        reason: 'UNSUPPORTED_BROWSER',
        message: 'Unable to initialize Firebase Messaging.',
      };
    }

    const token = await getToken(messaging, {
      vapidKey,
      serviceWorkerRegistration: registration,
    });

    if (!token) {
      return {
        ok: false,
        reason: 'TOKEN_FAILED',
        message: 'Could not generate an FCM registration token for this browser.',
      };
    }

    const res = await fetch('/api/notifications/devices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fcmToken: token,
        platform: 'web',
        deviceName: detectDeviceLabel(),
      }),
    });

    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.success) {
      return {
        ok: false,
        reason: 'SERVER_REGISTER_FAILED',
        message: json.error || 'Failed to register push device on server.',
      };
    }

    try {
      localStorage.setItem(LOCAL_FCM_TOKEN_KEY, token);
    } catch {}

    return { ok: true, token };
  } catch (err: any) {
    return {
      ok: false,
      reason: 'TOKEN_FAILED',
      message: err?.message || 'Unexpected error enabling browser push notifications.',
    };
  }
}

export async function revokeCurrentBrowserPushToken(): Promise<void> {
  if (typeof window === 'undefined') return;
  let storedToken: string | null = null;
  try {
    storedToken = localStorage.getItem(LOCAL_FCM_TOKEN_KEY);
    localStorage.removeItem(LOCAL_FCM_TOKEN_KEY);
  } catch {}

  try {
    const messaging = await getMessagingInstance();
    if (messaging) {
      await deleteToken(messaging).catch(() => {});
    }
  } catch {}

  if (storedToken) {
    await fetch('/api/notifications/devices', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fcmToken: storedToken }),
    }).catch(() => {});
  }
}

export async function subscribeForegroundPush(
  handler: (payload: MessagePayload) => void
): Promise<() => void> {
  const messaging = await getMessagingInstance();
  if (!messaging) return () => {};
  return onMessage(messaging, handler);
}
