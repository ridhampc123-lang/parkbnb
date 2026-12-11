import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth/session';
import { notificationService } from '@/lib/notifications/notification-service';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function PUT(req: NextRequest) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }
  const maintRes = await rejectIfMaintenanceForApi(session.role);
  if (maintRes) return maintRes;

  const body = await req.json().catch(() => ({}));
  const updated = await notificationService.updatePreferences(session.user.id, {
    in_app_enabled: typeof body.in_app_enabled === 'boolean' ? body.in_app_enabled : undefined,
    push_enabled: typeof body.push_enabled === 'boolean' ? body.push_enabled : undefined,
    checkout_reminders_enabled:
      typeof body.checkout_reminders_enabled === 'boolean' ? body.checkout_reminders_enabled : undefined,
    booking_alerts_enabled:
      typeof body.booking_alerts_enabled === 'boolean' ? body.booking_alerts_enabled : undefined,
    overstay_alerts_enabled:
      typeof body.overstay_alerts_enabled === 'boolean' ? body.overstay_alerts_enabled : undefined,
    admin_alerts_enabled:
      typeof body.admin_alerts_enabled === 'boolean' ? body.admin_alerts_enabled : undefined,
  });

  return NextResponse.json({ success: true, preferences: updated });
}
