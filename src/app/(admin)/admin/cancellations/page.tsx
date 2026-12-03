import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { hasPermission } from '@/lib/auth/rbac';
import { adminGetCancellationWorkspaceAction } from '@/server/actions/cancellation-actions';
import { repository } from '@/lib/db/supabase-repository';
import { CancellationsClient } from './cancellations-client';

export const dynamic = 'force-dynamic';

export default async function AdminCancellationsPage() {
  const session = await getServerSession();
  if (
    !session.isAuthenticated ||
    !session.user ||
    (!['admin', 'super_admin', 'operations_manager', 'finance_manager'].includes(session.role) &&
      !hasPermission(session, 'operations:arbitrate_disputes'))
  ) {
    redirect('/admin/login');
  }

  const [workspace, tickets] = await Promise.all([
    adminGetCancellationWorkspaceAction(),
    repository.getAllTickets(),
  ]);

  if ('error' in workspace && workspace.error) {
    redirect('/admin');
  }

  return (
    <CancellationsClient
      initialMetrics={(workspace as any).metrics}
      initialRequests={(workspace as any).requests || []}
      initialRefunds={(workspace as any).refunds || []}
      initialPolicies={(workspace as any).policies || []}
      initialHosts={(workspace as any).hosts || []}
      supportTickets={tickets || []}
    />
  );
}
