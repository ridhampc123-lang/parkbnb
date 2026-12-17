import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { hasPermission, isStaffRole } from '@/lib/auth/rbac';
import { marketplacePaymentService } from '@/lib/payments/marketplace-payment-service';
import { ReconciliationClient } from './reconciliation-client';

export const dynamic = 'force-dynamic';

export default async function AdminReconciliationPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const [runs, discrepancies] = await Promise.all([
    marketplacePaymentService.getReconciliationRuns(20),
    marketplacePaymentService.getReconciliationDiscrepancies('all'),
  ]);

  return (
    <ReconciliationClient
      runs={runs}
      discrepancies={discrepancies}
      canReconcile={hasPermission(session, 'finance:reconcile')}
    />
  );
}
