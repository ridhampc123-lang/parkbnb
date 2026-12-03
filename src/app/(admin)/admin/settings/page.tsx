import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { repository } from '@/lib/db/supabase-repository';
import { SettingsClient } from './settings-client';

export const dynamic = 'force-dynamic';

export default async function AdminSettingsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const rule = await repository.getActiveCommissionRule();
  const storeSettings = getLocalStore().getPlatformSettings();
  const settings = {
    ...storeSettings,
    platformCommissionRate: rule.commissionRate,
    gstRate: rule.gstRate,
  };

  return <SettingsClient initialSettings={settings} />;
}
