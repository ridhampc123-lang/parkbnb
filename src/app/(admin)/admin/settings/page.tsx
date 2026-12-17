import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { repository } from '@/lib/db/supabase-repository';
import { getMaintenanceState } from '@/lib/maintenance/maintenance-service';
import { SettingsClient } from './settings-client';

export const dynamic = 'force-dynamic';

export default async function AdminSettingsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const [rule, maintenance] = await Promise.all([
    repository.getActiveCommissionRule(),
    getMaintenanceState(true),
  ]);
  const storeSettings = getLocalStore().getPlatformSettings();
  const settings = {
    ...storeSettings,
    platformCommissionRate: rule.commissionRate,
    gstRate: rule.gstRate,
    emergencyMaintenanceMode: maintenance.enabled,
    supportHotline: maintenance.supportHotline,
    supportEmail: maintenance.supportEmail,
  };

  return (
    <SettingsClient
      initialSettings={settings}
      canManageGlobalCommission={session.role === 'super_admin'}
    />
  );
}
