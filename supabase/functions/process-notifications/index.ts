import { withSupabase } from 'npm:@supabase/server@1';

interface FcmCreds {
  projectId: string;
  clientEmail: string;
  privateKeyPem: string;
}

function normalizePrivateKeyPem(raw: string): string {
  let key = (raw || '').trim();
  while (
    (key.startsWith('"') && key.endsWith('"')) ||
    (key.startsWith("'") && key.endsWith("'"))
  ) {
    key = key.slice(1, -1).trim();
  }
  key = key
    .replace(/\\\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '')
    .trim();

  const pemMatch = key.match(
    /-----BEGIN (PRIVATE KEY|RSA PRIVATE KEY)-----([\s\S]*?)-----END \1-----/
  );
  if (pemMatch) {
    const label = pemMatch[1];
    const bodyBase64 = pemMatch[2].replace(/[^A-Za-z0-9+/=]/g, '');
    const wrapped = bodyBase64.match(/.{1,64}/g)?.join('\n') || '';
    return `-----BEGIN ${label}-----\n${wrapped}\n-----END ${label}-----\n`;
  }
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
  return key && !key.endsWith('\n') ? `${key}\n` : key;
}

function resolveFcmCredentials(): FcmCreds | null {
  const jsonRaw = Deno.env.get('FIREBASE_SERVICE_ACCOUNT_JSON');
  if (jsonRaw && jsonRaw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(jsonRaw);
      if (parsed.project_id && parsed.client_email && parsed.private_key) {
        return {
          projectId: String(parsed.project_id),
          clientEmail: String(parsed.client_email),
          privateKeyPem: normalizePrivateKeyPem(String(parsed.private_key)),
        };
      }
    } catch {
      // Fallback to individual secrets
    }
  }

  const projectId = Deno.env.get('FIREBASE_PROJECT_ID') || 'parkxora';
  const clientEmail = Deno.env.get('FIREBASE_CLIENT_EMAIL') || '';
  const privateKeyPem = normalizePrivateKeyPem(Deno.env.get('FIREBASE_PRIVATE_KEY') || '');

  if (!projectId || !clientEmail || !privateKeyPem) {
    return null;
  }

  return { projectId, clientEmail, privateKeyPem };
}

function base64Url(bytes: Uint8Array | string): string {
  const raw = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
  let binary = '';
  for (let i = 0; i < raw.length; i++) binary += String.fromCharCode(raw[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function importPemPrivateKey(pem: string): Promise<CryptoKey> {
  const cleaned = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(cleaned);
  const der = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) der[i] = binary.charCodeAt(i);
  return crypto.subtle.importKey(
    'pkcs8',
    der.buffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

let edgeTokenCache: { token: string; expMs: number; email: string } | null = null;

async function getEdgeFcmAccessToken(creds: FcmCreds): Promise<string> {
  const nowMs = Date.now();
  if (edgeTokenCache && edgeTokenCache.email === creds.clientEmail && edgeTokenCache.expMs - 60_000 > nowMs) {
    return edgeTokenCache.token;
  }

  const iat = Math.floor(nowMs / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64Url(
    JSON.stringify({
      iss: creds.clientEmail,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat,
      exp: iat + 3600,
    })
  );

  const key = await importPemPrivateKey(creds.privateKeyPem);
  const sigBuf = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(`${header}.${claims}`)
  );
  const assertion = `${header}.${claims}.${base64Url(new Uint8Array(sigBuf))}`;

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  const tokenJson = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenJson.access_token) {
    throw new Error(tokenJson.error_description || tokenJson.error || `OAuth2 HTTP ${tokenRes.status}`);
  }

  edgeTokenCache = {
    token: tokenJson.access_token,
    expMs: nowMs + (Number(tokenJson.expires_in) || 3500) * 1000,
    email: creds.clientEmail,
  };
  return edgeTokenCache.token;
}

async function sendFcmV1FromEdge(params: {
  creds: FcmCreds | null;
  token: string;
  title: string;
  body: string;
  eventType: string;
  bookingId?: string | null;
  notificationId?: string | null;
  link?: string | null;
}) {
  if (!params.creds) {
    return {
      ok: false,
      errorCode: 'FCM_SERVICE_ACCOUNT_MISSING',
      errorMessage: 'FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY secrets missing in Edge Function.',
      isInvalidToken: false,
      raw: null,
      messageId: null,
    };
  }

  const safeLink = params.link && params.link.startsWith('/') ? params.link : '/account/notifications';
  const payload = {
    message: {
      token: params.token,
      notification: { title: params.title, body: params.body },
      data: {
        event_type: String(params.eventType),
        booking_id: params.bookingId ? String(params.bookingId) : '',
        notification_id: params.notificationId ? String(params.notificationId) : '',
        link: safeLink,
      },
      webpush: {
        headers: { Urgency: 'high' },
        notification: {
          title: params.title,
          body: params.body,
          icon: '/icons/icon-192.svg',
          badge: '/icon.svg',
        },
        fcm_options: { link: safeLink },
      },
      android: { priority: 'HIGH', notification: { channel_id: 'parkbnb_alerts' } },
      apns: { headers: { 'apns-priority': '10' }, payload: { aps: { sound: 'default' } } },
    },
  };

  try {
    const accessToken = await getEdgeFcmAccessToken(params.creds);
    const res = await fetch(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(params.creds.projectId)}/messages:send`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      }
    );
    const json = await res.json().catch(() => ({}));
    if (res.ok && json.name) {
      return {
        ok: true,
        errorCode: null,
        errorMessage: null,
        isInvalidToken: false,
        raw: json,
        messageId: String(json.name),
      };
    }
    const details = Array.isArray(json?.error?.details) ? json.error.details : [];
    const code = details.find((d: any) => d?.errorCode)?.errorCode || json?.error?.status || `HTTP_${res.status}`;
    const msg = json?.error?.message || `FCM HTTP ${res.status}`;
    const upper = `${code} ${msg}`.toUpperCase();
    const isInvalidToken =
      res.status === 404 ||
      upper.includes('UNREGISTERED') ||
      upper.includes('NOT_FOUND') ||
      upper.includes('INVALID_ARGUMENT');

    return { ok: false, errorCode: String(code), errorMessage: String(msg), isInvalidToken, raw: json, messageId: null };
  } catch (err: any) {
    return {
      ok: false,
      errorCode: 'FCM_NETWORK_ERROR',
      errorMessage: err?.message || 'Edge FCM call failed',
      isInvalidToken: false,
      raw: null,
      messageId: null,
    };
  }
}

export default {
  fetch: withSupabase({ auth: 'secret' }, async (_req, ctx) => {
    const admin = ctx.supabaseAdmin;
    const creds = resolveFcmCredentials();
    const nowIso = new Date().toISOString();
    const stats = {
      jobsProcessed: 0,
      jobsCompleted: 0,
      jobsFailed: 0,
      deliveriesRetried: 0,
      deliveriesSucceeded: 0,
      invalidTokensRevoked: 0,
    };

    // Helper: create in-app notification + send FCM push to active user devices
    async function dispatchUserAlert(params: {
      userId: string;
      recipientRole: 'customer' | 'provider' | 'admin';
      notificationType: string;
      title: string;
      message: string;
      bookingId?: string | null;
      link?: string | null;
      idempotencyKey: string;
      jobId?: string | null;
      skipPush?: boolean;
    }) {
      const { data: prefs } = await admin
        .from('notification_preferences')
        .select('*')
        .eq('user_id', params.userId)
        .maybeSingle();

      const inAppEnabled = prefs ? prefs.in_app_enabled : true;
      const pushEnabled = !params.skipPush && (prefs ? prefs.push_enabled : true);

      let notificationId: string | null = null;

      if (inAppEnabled) {
        const { data: notif, error: insErr } = await admin
          .from('notifications')
          .insert({
            user_id: params.userId,
            booking_id: params.bookingId || null,
            recipient_role: params.recipientRole,
            title: params.title,
            message: params.message,
            notification_type: params.notificationType,
            data: {
              event_type: params.notificationType,
              booking_id: params.bookingId || null,
              link: params.link || null,
            },
            link: params.link || null,
            idempotency_key: params.idempotencyKey,
          })
          .select()
          .maybeSingle();

        if (insErr && insErr.code === '23505') {
          return { duplicate: true };
        }
        if (notif) {
          notificationId = notif.id;
          await admin.from('notification_deliveries').insert({
            notification_id: notificationId,
            job_id: params.jobId || null,
            user_id: params.userId,
            channel: 'in_app',
            status: 'sent',
            attempt_count: 1,
            sent_at: nowIso,
          });
        }
      }

      if (params.skipPush) {
        // Quick Book uses Supabase PostgreSQL + Realtime only (no push channels)
      } else if (!pushEnabled) {
        await admin.from('notification_deliveries').insert({
          notification_id: notificationId,
          job_id: params.jobId || null,
          user_id: params.userId,
          channel: 'push',
          status: 'skipped',
          error_code: 'PUSH_DISABLED_BY_USER',
          error_message: 'User disabled push notifications.',
          attempt_count: 0,
        });
      } else {
        const { data: devices } = await admin
          .from('notification_devices')
          .select('*')
          .eq('user_id', params.userId)
          .eq('is_active', true);

        if (!devices || devices.length === 0) {
          await admin.from('notification_deliveries').insert({
            notification_id: notificationId,
            job_id: params.jobId || null,
            user_id: params.userId,
            channel: 'push',
            status: 'skipped',
            error_code: 'NO_ACTIVE_DEVICE',
            error_message: 'No active FCM device tokens registered.',
            attempt_count: 0,
          });
        }

        for (const dev of devices || []) {
          const pushRes = await sendFcmV1FromEdge({
            creds,
            token: dev.fcm_token,
            title: params.title,
            body: params.message,
            eventType: params.notificationType,
            bookingId: params.bookingId,
            notificationId,
            link: params.link,
          });

          // Never mark push sent unless Firebase returns confirmed message ID
          const verifiedSent = Boolean(pushRes.ok && pushRes.messageId);

          if (pushRes.isInvalidToken) {
            stats.invalidTokensRevoked++;
            await admin
              .from('notification_devices')
              .update({ is_active: false, revoked_at: nowIso, updated_at: nowIso })
              .eq('id', dev.id);
          }

          await admin.from('notification_deliveries').insert({
            notification_id: notificationId,
            job_id: params.jobId || null,
            user_id: params.userId,
            device_id: dev.id,
            channel: 'push',
            status: verifiedSent ? 'sent' : 'failed',
            provider_message_id: verifiedSent ? pushRes.messageId : null,
            provider_response: pushRes.raw,
            error_code: pushRes.isInvalidToken ? 'INVALID_FCM_TOKEN' : pushRes.errorCode,
            error_message: pushRes.errorMessage,
            attempt_count: 1,
            sent_at: verifiedSent ? nowIso : null,
          });
        }
      }

      return { duplicate: false };
    }

    // 0. Expire stale Quick Book holds & auto-complete past unextended bookings
    try {
      await admin.rpc('expire_stale_quick_book_holds');
    } catch {
      // Safe if SQL migration has not yet added expire_stale_quick_book_holds
    }
    try {
      await admin.rpc('auto_checkout_expired_bookings');
    } catch {
      // Safe fallback direct update when RPC not yet migrated
      await admin
        .from('bookings')
        .update({
          status: 'completed',
          booking_state: 'completed',
          checkout_status: 'CHECKOUT_COMPLETED',
          occupancy_status: 'vacant_confirmed',
          gate_status: 'checked_out',
          departure_confirmed_at: nowIso,
          updated_at: nowIso,
        })
        .in('status', ['confirmed', 'active'])
        .lte('end_time', nowIso)
        .neq('checkout_status', 'OVERSTAY_CONFIRMED');
    }

    // 1. Atomically claim due pending scheduled jobs using PostgreSQL FOR UPDATE SKIP LOCKED
    const { data: dueJobs, error: jobsErr } = await admin.rpc('claim_due_notification_jobs', {
      p_limit: 100,
    });

    if (jobsErr) {
      return Response.json({ ok: false, error: jobsErr.message }, { status: 500 });
    }

    for (const job of dueJobs || []) {
      stats.jobsProcessed++;

      try {
        if (job.booking_id) {
          const { data: booking } = await admin
            .from('bookings')
            .select('*, space:parking_spaces(*)')
            .eq('id', job.booking_id)
            .maybeSingle();

          const currentScheduleVersion = Number(booking?.schedule_version || 1);
          const isStaleVersion =
            booking &&
            typeof job.booking_schedule_version === 'number' &&
            job.booking_schedule_version < currentScheduleVersion;

          if (
            !booking ||
            isStaleVersion ||
            booking.status === 'completed' ||
            String(booking.status).includes('cancelled') ||
            booking.checkout_status === 'CHECKOUT_COMPLETED' ||
            booking.occupancy_status === 'vacant_confirmed'
          ) {
            await admin
              .from('notification_jobs')
              .update({
                status: 'cancelled',
                last_error: isStaleVersion
                  ? `Superseded by booking schedule v${currentScheduleVersion}`
                  : 'Booking already completed or cancelled',
                updated_at: nowIso,
              })
              .eq('id', job.id);
            continue;
          }

          if ((job.job_type === 'reminder_15m' || job.job_type === 'reminder_10m') && booking.customer_response_status !== 'left') {
            await admin
              .from('bookings')
              .update({
                checkout_reminder_sent_at: nowIso,
                checkout_status: 'CHECKOUT_REMINDER_SENT',
                updated_at: nowIso,
              })
              .eq('id', booking.id);

            const isQuickBook = booking.source === 'quick_book' || booking.booking_type === 'instant';
            await dispatchUserAlert({
              userId: booking.customer_id,
              recipientRole: 'customer',
              notificationType: 'CHECKOUT_REMINDER_15M',
              title: '15 Minutes Left in Your ParkBnB Session',
              message: `Your reservation ${booking.booking_reference} ends in 15 minutes. Pay to extend extra time if needed, otherwise it will auto-checkout when your time finishes.`,
              bookingId: booking.id,
              link: `/account/bookings/${booking.id}`,
              idempotencyKey: `job_exec:${job.id}:cust`,
              jobId: job.id,
              skipPush: isQuickBook,
            });

            await dispatchUserAlert({
              userId: booking.provider_id,
              recipientRole: 'provider',
              notificationType: 'OWNER_UPCOMING_CHECKOUT',
              title: `Upcoming Checkout in 15m (${booking.booking_reference})`,
              message: `Scheduled checkout for your parking bay is in 15 minutes.`,
              bookingId: booking.id,
              link: '/host/bookings',
              idempotencyKey: `job_exec:${job.id}:owner`,
              jobId: job.id,
              skipPush: isQuickBook,
            });
          } else if (job.job_type === 'checkout_due') {
            const isQuickBook = booking.source === 'quick_book' || booking.booking_type === 'instant';
            if (booking.occupancy_status !== 'overstay_confirmed' && booking.checkout_status !== 'OVERSTAY_CONFIRMED') {
              await admin
                .from('bookings')
                .update({
                  status: 'completed',
                  booking_state: 'completed',
                  checkout_due_notice_sent_at: booking.checkout_due_notice_sent_at || nowIso,
                  checkout_status: 'CHECKOUT_COMPLETED',
                  occupancy_status: 'vacant_confirmed',
                  departure_confirmed_at: nowIso,
                  check_out_at: booking.check_out_at || booking.end_time,
                  gate_status: 'checked_out',
                  updated_at: nowIso,
                })
                .eq('id', booking.id);

              await dispatchUserAlert({
                userId: booking.customer_id,
                recipientRole: 'customer',
                notificationType: 'CHECKOUT_COMPLETED',
                title: 'Parking Time Ended — Auto Checked Out',
                message: `Your session ${booking.booking_reference} has ended and was automatically checked out.`,
                bookingId: booking.id,
                link: `/account/bookings/${booking.id}`,
                idempotencyKey: `job_exec:${job.id}:cust`,
                jobId: job.id,
                skipPush: isQuickBook,
              });

              await dispatchUserAlert({
                userId: booking.provider_id,
                recipientRole: 'provider',
                notificationType: 'SPACE_VACANCY_CONFIRMED',
                title: `Auto Checkout Complete (${booking.booking_reference})`,
                message: `Reservation ${booking.booking_reference} finished on schedule and auto-checked out. Your space is now open for new bookings.`,
                bookingId: booking.id,
                link: '/host/bookings',
                idempotencyKey: `job_exec:${job.id}:owner`,
                jobId: job.id,
                skipPush: isQuickBook,
              });
            }
          }
        }

        await admin.rpc('record_notification_job_outcome', {
          p_job_id: job.id,
          p_success: true,
          p_error: null,
        });

        stats.jobsCompleted++;
      } catch (err: any) {
        stats.jobsFailed++;
        await admin.rpc('record_notification_job_outcome', {
          p_job_id: job.id,
          p_success: false,
          p_error: err?.message || 'Job execution failed',
        });
      }
    }

    // 2. Retry failed FCM push deliveries (< 3 attempts)
    const { data: failedDeliveries } = await admin
      .from('notification_deliveries')
      .select('*, notification:notifications(*), device:notification_devices(*)')
      .eq('channel', 'push')
      .eq('status', 'failed')
      .lt('attempt_count', 3)
      .order('created_at', { ascending: true })
      .limit(40);

    for (const del of failedDeliveries || []) {
      const dev = del.device;
      const notif = del.notification;
      if (!dev || !dev.is_active || !notif) continue;

      stats.deliveriesRetried++;
      const pushRes = await sendFcmV1FromEdge({
        creds,
        token: dev.fcm_token,
        title: notif.title,
        body: notif.message,
        eventType: notif.notification_type,
        bookingId: notif.booking_id,
        notificationId: notif.id,
        link: notif.link,
      });

      const nextAttempt = (del.attempt_count || 0) + 1;
      const verifiedSent = Boolean(pushRes.ok && pushRes.messageId);
      if (verifiedSent) {
        stats.deliveriesSucceeded++;
      } else if (pushRes.isInvalidToken) {
        stats.invalidTokensRevoked++;
        await admin
          .from('notification_devices')
          .update({ is_active: false, revoked_at: nowIso, updated_at: nowIso })
          .eq('id', dev.id);
      }

      await admin
        .from('notification_deliveries')
        .update({
          status: verifiedSent ? 'sent' : 'failed',
          provider_message_id: verifiedSent ? pushRes.messageId : null,
          provider_response: pushRes.raw,
          error_code: pushRes.isInvalidToken ? 'INVALID_FCM_TOKEN' : pushRes.errorCode,
          error_message: pushRes.errorMessage,
          attempt_count: nextAttempt,
          sent_at: verifiedSent ? nowIso : null,
        })
        .eq('id', del.id);
    }

    return Response.json({
      ok: true,
      fcmConfigured: Boolean(creds),
      stats,
      processedAt: nowIso,
    });
  }),
};
