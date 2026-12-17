import { redirect } from 'next/navigation';
import { getMaintenanceState } from '@/lib/maintenance/maintenance-service';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { MaintenanceScreen } from '@/components/maintenance/maintenance-screen';

export const dynamic = 'force-dynamic';

export default async function MaintenancePage() {
  const [maintenance, session] = await Promise.all([
    getMaintenanceState(true),
    getServerSession(),
  ]);

  if (!maintenance.enabled) {
    redirect('/');
  }

  if (session.isAuthenticated && isStaffRole(session.role)) {
    redirect('/admin');
  }

  const portalType =
    session.isAuthenticated && session.role === 'provider'
      ? 'host'
      : session.isAuthenticated && session.role === 'customer'
        ? 'customer'
        : 'public';

  return (
    <MaintenanceScreen
      supportHotline={maintenance.supportHotline}
      supportEmail={maintenance.supportEmail}
      portalType={portalType}
    />
  );
}
