import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { repository, ensureValidUuid } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { resolveFcmServiceAccountCredentials } from '@/lib/notifications/fcm-v1';
import { notificationService } from '@/lib/notifications/notification-service';

export const dynamic = 'force-dynamic';

const TESTABLE_NOTIFICATION_EVENTS = [
  {
    eventType: 'CUSTOMER_WELCOME',
    label: 'Customer Registration Welcome',
    defaultRole: 'customer' as const,
    sampleTitle: '[TEST] Welcome to ParkBnB!',
    sampleMessage: 'Controlled admin test notification for customer registration welcome flow.',
    link: '/account/notifications',
  },
  {
    eventType: 'OWNER_WELCOME',
    label: 'Owner Registration Welcome',
    defaultRole: 'provider' as const,
    sampleTitle: '[TEST] Welcome to ParkBnB Hosting!',
    sampleMessage: 'Controlled admin test notification for owner registration welcome flow.',
    link: '/host/notifications',
  },
  {
    eventType: 'BOOKING_CONFIRMED',
    label: 'Booking Confirmation (Customer)',
    defaultRole: 'customer' as const,
    sampleTitle: '[TEST] Booking Confirmed',
    sampleMessage: 'Controlled admin test notification (no booking or payment record created).',
    link: '/account/notifications',
  },
  {
    eventType: 'NEW_BOOKING',
    label: 'New Booking Alert (Owner)',
    defaultRole: 'provider' as const,
    sampleTitle: '[TEST] New Booking Alert',
    sampleMessage: 'Controlled admin test notification for owner booking alerts (no booking created).',
    link: '/host/notifications',
  },
  {
    eventType: 'PAYMENT_FAILED',
    label: 'Payment Failed Alert',
    defaultRole: 'customer' as const,
    sampleTitle: '[TEST] Payment Failed Alert',
    sampleMessage: 'Controlled admin test notification for failed payment webhook alert.',
    link: '/account/notifications',
  },
  {
    eventType: 'CANCELLATION_APPROVED',
    label: 'Booking Cancellation Update',
    defaultRole: 'customer' as const,
    sampleTitle: '[TEST] Cancellation Update',
    sampleMessage: 'Controlled admin test notification for booking cancellation flow.',
    link: '/account/notifications',
  },
  {
    eventType: 'CHECKOUT_REMINDER_15M',
    label: 'Booking Checkout Reminder (15m)',
    defaultRole: 'customer' as const,
    sampleTitle: '[TEST] Checkout Reminder (15m)',
    sampleMessage: 'Controlled admin test notification for 15-minute checkout reminder.',
    link: '/account/notifications',
  },
  {
    eventType: 'CHECKOUT_COMPLETED',
    label: 'Booking Completion',
    defaultRole: 'customer' as const,
    sampleTitle: '[TEST] Booking Completed',
    sampleMessage: 'Controlled admin test notification for booking completion event.',
    link: '/account/notifications',
  },
  {
    eventType: 'ADMIN_DIRECT_NOTICE',
    label: 'Admin Notice / Announcement',
    defaultRole: 'admin' as const,
    sampleTitle: '[TEST] Admin Operations Notice',
    sampleMessage: 'Controlled admin test notification verifying direct operations delivery.',
    link: '/admin/notifications',
  },
] as const;

const testRequestSchema = z.object({
  recipientUserId: z.string().min(1),
  eventType: z.enum([
    'CUSTOMER_WELCOME',
    'OWNER_WELCOME',
    'BOOKING_CONFIRMED',
    'NEW_BOOKING',
    'PAYMENT_FAILED',
    'CANCELLATION_APPROVED',
    'CHECKOUT_REMINDER_15M',
    'CHECKOUT_COMPLETED',
    'ADMIN_DIRECT_NOTICE',
  ]),
  channelMode: z.enum(['in_app_and_push', 'in_app_only', 'push_only']).default('in_app_and_push'),
  customNote: z.string().max(180).optional(),
});

function getFcmConfigStatus() {
  const creds = resolveFcmServiceAccountCredentials();
  const missing: string[] = [];
  if (!creds) {
    if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
      if (!process.env.FIREBASE_CLIENT_EMAIL) missing.push('FIREBASE_CLIENT_EMAIL');
      if (!process.env.FIREBASE_PRIVATE_KEY) missing.push('FIREBASE_PRIVATE_KEY');
      if (!process.env.FIREBASE_PROJECT_ID && !process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID) {
        missing.push('FIREBASE_PROJECT_ID');
      }
    }
  }
  return {
    configured: Boolean(creds),
    projectId: creds?.projectId || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || null,
    missingEnvVars: missing,
  };
}

function roleToRecipientRole(role?: string | null): 'customer' | 'provider' | 'admin' {
  if (role === 'provider') return 'provider';
  if (role === 'admin' || role === 'super_admin' || role === 'operations_manager' || role === 'finance_manager') {
    return 'admin';
  }
  return 'customer';
}

export async function GET() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
  }
  if (!isStaffRole(session.role)) {
    return NextResponse.json({ error: 'Forbidden: Admin access required.' }, { status: 403 });
  }

  const supabase =
    getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test'
      ? getSupabaseServiceRoleClient()
      : null;

  let recipients: Array<{
    id: string;
    fullName: string;
    email: string | null;
    role: string;
    activeDeviceCount: number;
  }> = [];

  if (supabase) {
    try {
      const [{ data: profiles }, { data: devices }] = await Promise.all([
        supabase
          .from('profiles')
          .select('id, full_name, email, role, status')
          .neq('status', 'suspended')
          .order('created_at', { ascending: false })
          .limit(100),
        supabase
          .from('notification_devices')
          .select('user_id, is_active')
          .eq('is_active', true),
      ]);

      const countMap = new Map<string, number>();
      for (const d of devices || []) {
        const uid = String(d.user_id);
        countMap.set(uid, (countMap.get(uid) || 0) + 1);
      }

      recipients = (profiles || []).map((p: any) => ({
        id: String(p.id),
        fullName: String(p.full_name || p.email || 'User'),
        email: p.email || null,
        role: String(p.role || 'customer'),
        activeDeviceCount: countMap.get(String(p.id)) || 0,
      }));
    } catch {
      recipients = [];
    }
  } else {
    const store = getLocalStore();
    recipients = store
      .getAllProfiles()
      .filter((p) => p.status !== 'suspended')
      .slice(0, 100)
      .map((p) => ({
        id: p.id,
        fullName: p.full_name || p.email || 'User',
        email: p.email || null,
        role: p.role || 'customer',
        activeDeviceCount: store.getNotificationDevicesForUser(p.id, true).length,
      }));
  }

  let recentTestDeliveries: Array<{
    id: string;
    notificationId: string | null;
    userId: string;
    channel: string;
    status: string;
    providerMessageId: string | null;
    errorCode: string | null;
    errorMessage: string | null;
    createdAt: string;
  }> = [];

  if (supabase) {
    try {
      const { data: testNotifs } = await supabase
        .from('notifications')
        .select('id, idempotency_key')
        .like('idempotency_key', 'admin_test:%')
        .order('created_at', { ascending: false })
        .limit(30);

      const notifIds = (testNotifs || []).map((n: any) => n.id);
      if (notifIds.length > 0) {
        const { data: dels } = await supabase
          .from('notification_deliveries')
          .select('id, notification_id, user_id, channel, status, provider_message_id, error_code, error_message, created_at')
          .in('notification_id', notifIds)
          .order('created_at', { ascending: false })
          .limit(50);

        recentTestDeliveries = (dels || []).map((d: any) => ({
          id: String(d.id),
          notificationId: d.notification_id ? String(d.notification_id) : null,
          userId: String(d.user_id),
          channel: String(d.channel),
          status: String(d.status),
          providerMessageId: d.provider_message_id || null,
          errorCode: d.error_code || null,
          errorMessage: d.error_message || null,
          createdAt: String(d.created_at),
        }));
      }
    } catch {}
  }

  return NextResponse.json(
    {
      success: true,
      fcm: getFcmConfigStatus(),
      events: TESTABLE_NOTIFICATION_EVENTS,
      recipients,
      recentTestDeliveries,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(req: NextRequest) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
  }
  if (!isStaffRole(session.role)) {
    return NextResponse.json({ error: 'Forbidden: Admin access required.' }, { status: 403 });
  }

  const rawBody = await req.json().catch(() => ({}));
  const parsed = testRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid test notification request.', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { recipientUserId, eventType, channelMode, customNote } = parsed.data;
  const spec = TESTABLE_NOTIFICATION_EVENTS.find((e) => e.eventType === eventType)!;
  const recipientProfile = await repository.getProfileById(recipientUserId);

  if (!recipientProfile) {
    return NextResponse.json({ error: 'Selected recipient user was not found.' }, { status: 404 });
  }

  const recipientRole = roleToRecipientRole(recipientProfile.role);
  const activeDevices = await notificationService.getUserDevices(recipientProfile.id, true);
  const fcmStatus = getFcmConfigStatus();
  const testRunId = crypto.randomUUID().slice(0, 8);
  const timestamp = new Date().toISOString();
  const eventId = `admin_test:${eventType}:${ensureValidUuid(recipientProfile.id)}:${testRunId}`;

  const message = customNote?.trim()
    ? `${spec.sampleMessage} Note: ${customNote.trim()}`
    : spec.sampleMessage;

  const recipientLink =
    recipientRole === 'provider'
      ? '/host/notifications'
      : recipientRole === 'admin'
        ? '/admin/notifications'
        : '/account/notifications';

  const result = await notificationService.sendNotification({
    userId: recipientProfile.id,
    recipientRole,
    eventType,
    title: spec.sampleTitle,
    message,
    link: recipientLink,
    idempotencyKey: eventId,
    skipInApp: channelMode === 'push_only',
    skipPush: channelMode === 'in_app_only',
    metadata: {
      is_test: true,
      test_run_id: testRunId,
      triggered_by_admin_id: session.user.id,
      triggered_by_admin_email: session.user.email,
      channel_mode: channelMode,
    },
  });

  const inAppDelivery = result.deliveries.find((d) => d.channel === 'in_app') || null;
  const pushDeliveries = result.deliveries.filter((d) => d.channel === 'push');

  return NextResponse.json(
    {
      success: true,
      isTest: true,
      timestamp,
      eventId,
      eventType,
      channelMode,
      recipient: {
        id: recipientProfile.id,
        fullName: recipientProfile.full_name || recipientProfile.email || 'User',
        role: recipientProfile.role,
        activeDeviceCount: activeDevices.length,
      },
      fcm: fcmStatus,
      created: result.created,
      notificationId: result.notification?.id || null,
      inAppStatus: inAppDelivery?.status || (channelMode === 'push_only' ? 'skipped' : 'unknown'),
      inAppError: inAppDelivery?.error_message || null,
      pushAttempted: result.pushAttempted,
      pushSucceeded: result.pushSucceeded,
      pushFailed: result.pushFailed,
      deliveries: result.deliveries.map((d) => ({
        id: d.id,
        channel: d.channel,
        status: d.status,
        providerMessageId: d.provider_message_id || null,
        errorCode: d.error_code || null,
        errorMessage: d.error_message || null,
        attemptCount: d.attempt_count,
        sentAt: d.sent_at || null,
        createdAt: d.created_at,
      })),
      pushSummary: pushDeliveries.map((d) => ({
        status: d.status,
        providerMessageId: d.provider_message_id || null,
        errorCode: d.error_code || null,
        errorMessage: d.error_message || null,
      })),
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
