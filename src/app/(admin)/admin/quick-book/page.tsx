import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { hasPermission } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { quickBookService } from '@/lib/quick-book/quick-book-service';
import { QuickBookAdminClient } from './quick-book-admin-client';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function AdminQuickBookPage() {
  const session = await getServerSession();
  const allowed =
    session.isAuthenticated &&
    session.user &&
    (['admin', 'super_admin', 'operations_manager', 'finance_manager'].includes(session.role) ||
      hasPermission(session, 'admin:full_access'));

  if (!allowed) {
    redirect('/admin');
  }

  const [workspace, allAuditLogs] = await Promise.all([
    quickBookService.getAdminQuickBookWorkspace(),
    repository.getAuditLogs(100),
  ]);

  const nowMs = Date.now();
  const activeHolds = workspace.holds.filter(
    (h) => h.is_active && new Date(h.expires_at).getTime() > nowMs
  );
  const expiredHolds = workspace.holds.filter(
    (h) => !h.is_active || new Date(h.expires_at).getTime() <= nowMs
  );
  const failedQuickBookings = workspace.quickBookBookings.filter((b) =>
    ['payment_failed', 'expired', 'cancelled_by_admin'].includes(b.status)
  );

  return (
    <QuickBookAdminClient
      initialWorkspace={{
        globalConfig: workspace.globalConfig,
        listings: workspace.spacesWithSettings.map(({ space, settings }) => ({
          id: space.id,
          title: space.title,
          city: space.property?.city || 'India',
          area: space.property?.area || '',
          hourlyRate: space.hourly_rate,
          totalCapacity: space.total_capacity || 1,
          quickBookEnabled: Boolean(settings.is_enabled && !settings.admin_disabled),
          settings,
        })),
        activeHolds,
        expiredHolds,
        quickBookings: workspace.quickBookBookings,
        failedQuickBookings,
        auditLogs: allAuditLogs.filter(
          (l) => l.action?.includes('QUICK_BOOK') || l.action?.includes('HOLD')
        ),
      }}
    />
  );
}
