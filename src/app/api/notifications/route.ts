import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth/session';
import { notificationService } from '@/lib/notifications/notification-service';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }
  const maintRes = await rejectIfMaintenanceForApi(session.role);
  if (maintRes) return maintRes;

  const limitParam = Number(req.nextUrl.searchParams.get('limit') || '60');
  const limit = Number.isFinite(limitParam) ? Math.min(200, Math.max(1, limitParam)) : 60;
  const unreadOnly = req.nextUrl.searchParams.get('unreadOnly') === 'true';

  const [inbox, preferences, devices] = await Promise.all([
    notificationService.getUserNotifications(session.user.id, limit, { unreadOnly }),
    notificationService.getPreferences(session.user.id),
    notificationService.getUserDevicesForClient(session.user.id, false),
  ]);

  return NextResponse.json(
    {
      success: true,
      notifications: inbox.notifications,
      unreadCount: inbox.unreadCount,
      preferences,
      devices,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function PATCH(req: NextRequest) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }
  const maintRes = await rejectIfMaintenanceForApi(session.role);
  if (maintRes) return maintRes;

  const body = await req.json().catch(() => ({}));
  if (body.markAll === true) {
    await notificationService.markAllAsRead(session.user.id);
    return NextResponse.json({ success: true });
  }

  const notificationId = typeof body.notificationId === 'string' ? body.notificationId.trim() : '';
  if (!notificationId) {
    return NextResponse.json({ error: 'notificationId or markAll=true is required' }, { status: 400 });
  }

  await notificationService.markAsRead(session.user.id, notificationId);
  return NextResponse.json({ success: true });
}
