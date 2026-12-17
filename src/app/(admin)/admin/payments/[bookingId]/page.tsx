import { notFound, redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { hasPermission, isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { calculateMarketplaceSplitPaise, inrToPaise } from '@/lib/payments/commission-engine';
import { marketplacePaymentService } from '@/lib/payments/marketplace-payment-service';
import { TransactionDetailClient } from './detail-client';

export const dynamic = 'force-dynamic';

export default async function AdminTransactionDetailPage({
  params,
}: {
  params: Promise<{ bookingId: string }>;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const { bookingId } = await params;
  const booking = await repository.getBookingById(bookingId);
  if (!booking) {
    notFound();
  }

  const [
    paymentLedgers,
    transfers,
    reversals,
    routeAccount,
    refunds,
    ledgerEntries,
    webhookInbox,
    discrepancies,
    space,
    customer,
    owner,
  ] = await Promise.all([
    marketplacePaymentService.getPaymentLedgerByBookingId(bookingId),
    marketplacePaymentService.getTransfersByBookingId(bookingId),
    marketplacePaymentService.getReversalsByBookingId(bookingId),
    marketplacePaymentService.getOwnerRouteAccount(booking.provider_id),
    cancellationRepo.getRefunds({ bookingId }),
    repository.getAllLedgerEntries(500),
    marketplacePaymentService.getWebhookInboxEvents(300),
    marketplacePaymentService.getReconciliationDiscrepancies('all'),
    repository.getSpaceById(booking.space_id),
    repository.getProfileById(booking.customer_id),
    repository.getProfileById(booking.provider_id),
  ]);

  const paymentIds = new Set(paymentLedgers.map((l) => l.razorpay_payment_id));
  const transferIds = new Set(transfers.map((t) => t.razorpay_transfer_id).filter(Boolean) as string[]);

  const bookingWebhooks = webhookInbox.filter((w) => {
    const entity = String(w.entity_id || '');
    const payloadStr = JSON.stringify(w.payload || {});
    return (
      entity === booking.id ||
      paymentIds.has(entity) ||
      transferIds.has(entity) ||
      payloadStr.includes(booking.id)
    );
  });

  const bookingDiscrepancies = discrepancies.filter((d) => d.booking_id === booking.id);
  const bookingLedger = ledgerEntries.filter((l) => l.booking_id === booking.id);

  const pct =
    paymentLedgers[0]?.commission_percentage ??
    booking.commission_percentage ??
    (booking.commission_rate !== undefined && booking.commission_rate !== null
      ? Number((booking.commission_rate * 100).toFixed(2))
      : 10);
  const split = calculateMarketplaceSplitPaise(
    paymentLedgers[0]?.gross_amount_paise ?? booking.gross_amount_paise ?? inrToPaise(booking.total_amount),
    pct
  );

  return (
    <TransactionDetailClient
      booking={booking}
      spaceTitle={space?.title || booking.space?.title || booking.space_id}
      customerLabel={customer?.full_name || booking.customer_display_name || booking.customer_id}
      ownerLabel={owner?.full_name || booking.owner_public_id || booking.provider_id}
      split={split}
      paymentLedgers={paymentLedgers}
      transfers={transfers}
      reversals={reversals}
      routeAccount={routeAccount}
      refunds={refunds}
      ledgerEntries={bookingLedger}
      webhooks={bookingWebhooks}
      discrepancies={bookingDiscrepancies}
      canManageRoute={hasPermission(session, 'finance:manage_route_accounts')}
      canReleaseHold={hasPermission(session, 'finance:disburse_payouts')}
    />
  );
}
