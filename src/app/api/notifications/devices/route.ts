import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth/session';
import { notificationService } from '@/lib/notifications/notification-service';
import { NotificationPlatform } from '@/types/database';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }
  const maintRes = await rejectIfMaintenanceForApi(session.role);
  if (maintRes) return maintRes;

  const body = await req.json().catch(() => ({}));
  const fcmToken = typeof body.fcmToken === 'string' ? body.fcmToken.trim() : '';
  const platform: NotificationPlatform =
    body.platform === 'android' || body.platform === 'ios' ? body.platform : 'web';
  const deviceName =
    typeof body.deviceName === 'string'
      ? body.deviceName.slice(0, 80)
      : typeof body.deviceLabel === 'string'
        ? body.deviceLabel.slice(0, 80)
        : null;
  const userAgent = req.headers.get('user-agent') || null;

  if (!fcmToken || fcmToken.length < 10) {
    return NextResponse.json({ error: 'Valid FCM registration token is required.' }, { status: 400 });
  }

  const result = await notificationService.registerDeviceToken({
    userId: session.user.id,
    fcmToken,
    platform,
    deviceName,
    userAgent,
  });

  if (!result.success) {
    return NextResponse.json({ error: result.error || 'Failed to register device' }, { status: 400 });
  }

  return NextResponse.json({
    success: true,
    device: result.device ? notificationService.redactDeviceToken(result.device) : undefined,
  });
}

export async function DELETE(req: NextRequest) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }
  const maintRes = await rejectIfMaintenanceForApi(session.role);
  if (maintRes) return maintRes;

  const body = await req.json().catch(() => ({}));
  const fcmToken = typeof body.fcmToken === 'string' ? body.fcmToken.trim() : undefined;
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : undefined;

  if (!fcmToken && !deviceId) {
    return NextResponse.json({ error: 'fcmToken or deviceId is required' }, { status: 400 });
  }

  await notificationService.revokeDeviceToken({
    userId: session.user.id,
    fcmToken,
    deviceId,
  });

  return NextResponse.json({ success: true });
}
