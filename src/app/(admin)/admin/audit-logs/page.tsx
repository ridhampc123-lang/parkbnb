import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { AuditLogsClient } from './audit-logs-client';

export const dynamic = 'force-dynamic';

export default async function AdminAuditLogsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const auditLogs = await repository.getAuditLogs(300);
  return <AuditLogsClient initialAuditLogs={auditLogs} />;
}
