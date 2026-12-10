import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { hasPermission } from '@/lib/auth/rbac';
import { adminGetLegalWorkspaceAction } from '@/server/actions/legal-actions';
import { LegalAdminClient } from './legal-admin-client';

export const dynamic = 'force-dynamic';

export default async function AdminLegalCompliancePage() {
  const session = await getServerSession();
  if (
    !session.isAuthenticated ||
    !session.user ||
    (!['admin', 'super_admin', 'operations_manager', 'finance_manager'].includes(session.role) &&
      !hasPermission(session, 'admin:full_access'))
  ) {
    redirect('/admin/login');
  }

  const workspace = await adminGetLegalWorkspaceAction();
  if ('error' in workspace && workspace.error) {
    redirect('/admin');
  }

  return (
    <LegalAdminClient
      initialBusinessSettings={(workspace as any).businessSettings}
      initialDocuments={(workspace as any).documents || []}
      initialDeletionRequests={(workspace as any).deletionRequests || []}
      initialAcceptances={(workspace as any).acceptances || []}
      initialContactSubmissions={(workspace as any).contactSubmissions || []}
      initialRetentionRecords={(workspace as any).retentionRecords || []}
      initialAuditLogs={(workspace as any).auditLogs || []}
    />
  );
}
