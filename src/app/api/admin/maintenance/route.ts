import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { hasPermission, isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import {
  getMaintenanceState,
  setMaintenanceMode,
} from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function GET() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const state = await getMaintenanceState();
  return NextResponse.json(
    {
      success: true,
      enabled: state.enabled,
      state,
      canToggle: hasPermission(session, 'admin:full_access'),
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(request: Request) {
  try {
    const session = await getServerSession();
    if (!session.isAuthenticated || !session.user) {
      return NextResponse.json(
        { error: 'Your admin session expired. Please sign in again.' },
        { status: 401 }
      );
    }

    if (!hasPermission(session, 'admin:full_access')) {
      return NextResponse.json(
        { error: 'Forbidden: Only Admin or Super Admin can toggle Maintenance Mode.' },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const current = await getMaintenanceState();
    const nextEnabled =
      typeof body?.enabled === 'boolean' ? body.enabled : !current.enabled;

    const state = await setMaintenanceMode({
      enabled: nextEnabled,
      adminId: session.user.id,
      adminEmail: session.profile?.email || session.user.email || 'admin@parkbnb.in',
    });

    repository.invalidateAdminMetricsCache();
    try {
      revalidatePath('/admin/settings');
      revalidatePath('/admin');
      revalidatePath('/account');
      revalidatePath('/host');
      revalidatePath('/search');
      revalidatePath('/maintenance');
      revalidatePath('/');
    } catch {
      // Non-blocking if revalidatePath cannot run in current context
    }

    return NextResponse.json(
      {
        success: true,
        enabled: state.enabled,
        state,
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || 'Failed to update maintenance mode.' },
      { status: 500 }
    );
  }
}
