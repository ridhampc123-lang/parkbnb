import crypto from 'crypto';

export interface FcmServiceAccountCredentials {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

export interface FcmPushMessage {
  token: string;
  title: string;
  body: string;
  link?: string | null;
  eventType: string;
  bookingId?: string | null;
  notificationId?: string | null;
  tag?: string;
}

export interface FcmSendResult {
  ok: boolean;
  statusCode: number;
  providerMessageId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  isInvalidToken: boolean;
  rawResponse?: Record<string, unknown> | null;
}

export type FcmTransportFn = (params: {
  projectId: string;
  accessToken: string;
  payload: Record<string, unknown>;
}) => Promise<FcmSendResult>;

let cachedOAuthToken: { accessToken: string; expiresAtMs: number; clientEmail: string } | null = null;

/**
 * Normalizes PEM private keys pasted into Vercel / dotenv environments:
 * strips accidental surrounding quotes, converts escaped \\n / \n to real newlines,
 * and normalizes CRLF line endings so OpenSSL can decode the PKCS#8 key reliably.
 */
function normalizePrivateKey(raw: string): string {
  let key = (raw || '').trim();
  // Strip accidental wrapping quotes added in Vercel env var UI
  while (
    (key.startsWith('"') && key.endsWith('"')) ||
    (key.startsWith("'") && key.endsWith("'"))
  ) {
    key = key.slice(1, -1).trim();
  }
  // Handle double-escaped (\\n) and single-escaped (\n) newlines, plus CRLF
  key = key
    .replace(/\\\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '')
    .trim();

  // Reconstruct canonical PEM lines if someone pasted the key with spaces instead of newlines
  const pemMatch = key.match(
    /-----BEGIN (PRIVATE KEY|RSA PRIVATE KEY)-----([\s\S]*?)-----END \1-----/
  );
  if (pemMatch) {
    const label = pemMatch[1];
    const bodyBase64 = pemMatch[2].replace(/[^A-Za-z0-9+/=]/g, '');
    const wrapped = bodyBase64.match(/.{1,64}/g)?.join('\n') || '';
    return `-----BEGIN ${label}-----\n${wrapped}\n-----END ${label}-----\n`;
  }

  // Handle keys pasted into Vercel with ONLY the base64 body (BEGIN/END header lines omitted)
  const strippedBase64 = key.replace(/\s+/g, '');
  if (
    !key.includes('-----BEGIN') &&
    !key.includes('-----END') &&
    strippedBase64.length >= 1200 &&
    /^[A-Za-z0-9+/=]+$/.test(strippedBase64)
  ) {
    const wrapped = strippedBase64.match(/.{1,64}/g)?.join('\n') || '';
    return `-----BEGIN PRIVATE KEY-----\n${wrapped}\n-----END PRIVATE KEY-----\n`;
  }

  // Ensure a trailing newline for strict OpenSSL PEM parsing
  if (key && !key.endsWith('\n')) {
    key += '\n';
  }
  return key;
}

/**
 * Resolves Firebase Service Account credentials strictly from server-side environment variables.
 * Never exposed to client bundles.
 */
export function resolveFcmServiceAccountCredentials(): FcmServiceAccountCredentials | null {
  const jsonRaw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (jsonRaw && jsonRaw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(jsonRaw);
      const projectId = parsed.project_id || process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
      const clientEmail = parsed.client_email;
      const privateKey = typeof parsed.private_key === 'string' ? normalizePrivateKey(parsed.private_key) : '';
      if (projectId && clientEmail && privateKey) {
        return { projectId, clientEmail, privateKey };
      }
    } catch {
      // Fall through to individual env vars
    }
  }

  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || '';
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL || '';
  const rawPrivateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  const privateKey = normalizePrivateKey(rawPrivateKey);

  if (!projectId || !clientEmail || !privateKey) {
    return null;
  }

  return { projectId, clientEmail, privateKey };
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Mints a signed RS256 Google OAuth2 JWT assertion and exchanges it for a short-lived FCM scope bearer token.
 */
export async function getGoogleFcmAccessToken(creds: FcmServiceAccountCredentials): Promise<string> {
  const nowMs = Date.now();
  if (
    cachedOAuthToken &&
    cachedOAuthToken.clientEmail === creds.clientEmail &&
    cachedOAuthToken.expiresAtMs - 60_000 > nowMs
  ) {
    return cachedOAuthToken.accessToken;
  }

  const nowSec = Math.floor(nowMs / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: creds.clientEmail,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );

  const signingInput = `${header}.${claimSet}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  let keyObject: crypto.KeyObject;
  try {
    keyObject = crypto.createPrivateKey({ key: creds.privateKey, format: 'pem' });
  } catch (err: any) {
    const hasBegin = creds.privateKey.includes('-----BEGIN');
    const hasEnd = creds.privateKey.includes('-----END');
    const lines = creds.privateKey.split('\n').filter(Boolean).length;
    throw new Error(
      `Invalid FIREBASE_PRIVATE_KEY PEM (${err?.message || 'decode failed'}; len=${creds.privateKey.length}, lines=${lines}, hasBegin=${hasBegin}, hasEnd=${hasEnd}). Re-copy private_key from Firebase JSON without outer quotes.`
    );
  }
  const signature = base64UrlEncode(signer.sign(keyObject));
  const assertion = `${signingInput}.${signature}`;

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  const tokenJson = (await tokenRes.json().catch(() => ({}))) as Record<string, any>;
  if (!tokenRes.ok || !tokenJson.access_token) {
    throw new Error(tokenJson.error_description || tokenJson.error || `OAuth2 HTTP ${tokenRes.status}`);
  }

  cachedOAuthToken = {
    accessToken: tokenJson.access_token,
    expiresAtMs: nowMs + (Number(tokenJson.expires_in) || 3500) * 1000,
    clientEmail: creds.clientEmail,
  };

  return cachedOAuthToken.accessToken;
}

/**
 * Builds privacy-safe FCM HTTP v1 payload supporting Web, Android, and iOS APNs.
 */
export function buildFcmV1Payload(msg: FcmPushMessage): Record<string, unknown> {
  const safeLink = msg.link && msg.link.startsWith('/') ? msg.link : '/account/notifications';
  const appBase = (process.env.NEXT_PUBLIC_APP_URL || '').trim().replace(/\/$/, '');
  const fullHttpsLink =
    appBase && appBase.startsWith('https://') ? `${appBase}${safeLink}` : undefined;
  const tag = msg.tag || `${msg.eventType}_${msg.bookingId || 'general'}`;

  return {
    message: {
      token: msg.token,
      notification: {
        title: msg.title,
        body: msg.body,
      },
      data: {
        event_type: String(msg.eventType),
        booking_id: msg.bookingId ? String(msg.bookingId) : '',
        notification_id: msg.notificationId ? String(msg.notificationId) : '',
        link: safeLink,
      },
      webpush: {
        headers: {
          Urgency: 'high',
        },
        notification: {
          title: msg.title,
          body: msg.body,
          icon: '/icons/icon-192.svg',
          badge: '/icon.svg',
          tag,
          requireInteraction: msg.eventType.includes('OVERDUE') || msg.eventType.includes('CHECKOUT'),
        },
        fcm_options: {
          link: fullHttpsLink || safeLink,
        },
      },
      android: {
        priority: 'HIGH',
        notification: {
          channel_id: 'parkbnb_alerts',
          sound: 'default',
          tag,
        },
      },
      apns: {
        headers: {
          'apns-priority': '10',
        },
        payload: {
          aps: {
            sound: 'default',
            'mutable-content': 1,
          },
        },
      },
    },
  };
}

function detectInvalidTokenError(errorCode: string | null | undefined, statusCode: number, rawBody: any): boolean {
  const details = Array.isArray(rawBody?.error?.details) ? rawBody.error.details : [];
  const fcmErrorCode = details.find((d: any) => d?.errorCode)?.errorCode || errorCode || '';
  const combined = `${fcmErrorCode} ${rawBody?.error?.status || ''} ${rawBody?.error?.message || ''}`.toUpperCase();

  return (
    statusCode === 404 ||
    combined.includes('UNREGISTERED') ||
    combined.includes('NOT_FOUND') ||
    combined.includes('REGISTRATION_TOKEN_NOT_REGISTERED') ||
    combined.includes('INVALID_ARGUMENT')
  );
}

/**
 * Sends a single FCM HTTP v1 push message using real Google OAuth2 + FCM REST API.
 * Honest reporting: NEVER returns ok=true if credentials are missing or FCM rejects.
 */
export async function sendFcmV1PushMessage(
  msg: FcmPushMessage,
  customTransport?: FcmTransportFn
): Promise<FcmSendResult> {
  if (!msg.token || msg.token.trim().length < 10) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'INVALID_TOKEN_FORMAT',
      errorMessage: 'FCM registration token is empty or malformed',
      isInvalidToken: true,
    };
  }

  const payload = buildFcmV1Payload(msg);

  if (customTransport) {
    const projectId = process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || 'parkxora';
    return customTransport({
      projectId,
      accessToken: 'injected-transport',
      payload,
    });
  }

  const creds = resolveFcmServiceAccountCredentials();
  if (!creds) {
    return {
      ok: false,
      statusCode: 503,
      errorCode: 'FCM_SERVICE_ACCOUNT_MISSING',
      errorMessage:
        'Firebase Service Account credentials (FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY) are not configured on the server.',
      isInvalidToken: false,
    };
  }

  try {
    const accessToken = await getGoogleFcmAccessToken(creds);
    const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(creds.projectId)}/messages:send`;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const json = (await res.json().catch(() => ({}))) as Record<string, any>;

    if (res.ok && json.name) {
      return {
        ok: true,
        statusCode: res.status,
        providerMessageId: String(json.name),
        isInvalidToken: false,
        rawResponse: json,
      };
    }

    const details = Array.isArray(json?.error?.details) ? json.error.details : [];
    const fcmErrCode = details.find((d: any) => d?.errorCode)?.errorCode || json?.error?.status || `HTTP_${res.status}`;
    const errMsg = json?.error?.message || `FCM HTTP ${res.status}`;
    const isInvalidToken = detectInvalidTokenError(fcmErrCode, res.status, json);

    return {
      ok: false,
      statusCode: res.status,
      errorCode: String(fcmErrCode),
      errorMessage: String(errMsg),
      isInvalidToken,
      rawResponse: json,
    };
  } catch (err: any) {
    return {
      ok: false,
      statusCode: 500,
      errorCode: 'FCM_NETWORK_ERROR',
      errorMessage: err?.message || 'Failed to contact Firebase Cloud Messaging HTTP v1 API',
      isInvalidToken: false,
    };
  }
}
