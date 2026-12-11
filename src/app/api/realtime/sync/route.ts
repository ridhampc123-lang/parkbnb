import { NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { realtimeBus } from '@/lib/realtime/event-bus';
import { getMaintenanceState } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const [session, maintenance] = await Promise.all([
    getServerSession(),
    getMaintenanceState(),
  ]);
  const userId = session.isAuthenticated && session.user ? session.user.id : null;
  const role = session.isAuthenticated ? session.role : 'guest';
  const isStaff = isStaffRole(role);

  const { searchParams } = new URL(request.url);
  const sinceRev = Number(searchParams.get('sinceRev') || '0');
  const currentRevision = realtimeBus.getRevision();

  const rawEvents =
    Number.isFinite(sinceRev) && sinceRev > 0
      ? realtimeBus.getEventsSince(sinceRev, userId, role)
      : [];

  // During maintenance mode, only expose `system` maintenance events to non-staff users
  const events =
    maintenance.enabled && !isStaff
      ? rawEvents.filter((evt) => evt.domain === 'system')
      : rawEvents;

  return NextResponse.json(
    {
      success: true,
      revision: currentRevision,
      maintenanceMode: maintenance.enabled,
      changed: events.length > 0,
      events,
      timestamp: new Date().toISOString(),
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      },
    }
  );
}
