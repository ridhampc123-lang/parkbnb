import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { GuidesAdminClient } from './guides-client';

export const dynamic = 'force-dynamic';

export default async function AdminGuidesPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const { guides, tableMissing } = await repository.getHowItWorksGuides(false);

  return <GuidesAdminClient initialGuides={guides} tableMissing={tableMissing} />;
}
