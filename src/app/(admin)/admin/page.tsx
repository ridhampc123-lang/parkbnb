import { repository } from '@/lib/db/supabase-repository';
import { AdminDashboardClient } from './admin-dashboard-client';
import { getServerSession } from '@/lib/auth/session';
import { redirect } from 'next/navigation';
import { isStaffRole } from '@/lib/auth/rbac';

export const dynamic = 'force-dynamic';

export default async function AdminDashboardPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const now = new Date();
  const startOfTodayIso = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  ).toISOString();
  const days7AgoIso = new Date(now.getTime() - 7 * 24 * 60 * 60_000).toISOString();
  const days30AgoIso = new Date(now.getTime() - 30 * 24 * 60 * 60_000).toISOString();

  const [allMetrics, todayMetrics, d7Metrics, d30Metrics] = await Promise.all([
    repository.getAdminMetrics(),
    repository.getAdminMetrics({ startDate: startOfTodayIso }),
    repository.getAdminMetrics({ startDate: days7AgoIso }),
    repository.getAdminMetrics({ startDate: days30AgoIso }),
  ]);

  return (
    <div className="p-6 md:p-8">
      <AdminDashboardClient
        initialMetrics={allMetrics}
        metricsByWindow={{
          today: todayMetrics,
          '7days': d7Metrics,
          '30days': d30Metrics,
          all: allMetrics,
        }}
      />
    </div>
  );
}
