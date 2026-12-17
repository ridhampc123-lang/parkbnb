import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { hasPermission, isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { commissionService, calculateMarketplaceSplitPaise, inrToPaise } from '@/lib/payments/commission-engine';
import { marketplacePaymentService } from '@/lib/payments/marketplace-payment-service';
import { getRazorpayRouteConfig } from '@/lib/payments/razorpay-route';
import { PaymentsClient } from './payments-client';

export const dynamic = 'force-dynamic';

export default async function AdminPaymentsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const [
    ledger,
    summary,
    refunds,
    providerProfiles,
    bookings,
    profiles,
    spaces,
    paymentLedgers,
    transfers,
    reversals,
    routeAccounts,
    commissionSettings,
    ownerOverrides,
    commissionHistory,
    openDiscrepancies,
    auditLogs,
  ] = await Promise.all([
    repository.getAllLedgerEntries(500),
    repository.getAdminCommissionSummary(),
    cancellationRepo.getRefunds(),
    repository.getAllProviderProfiles(500),
    repository.getAllBookings(500),
    repository.getAllProfiles(500),
    repository.getAllSpaces(),
    marketplacePaymentService.getAllPaymentLedger(1000),
    marketplacePaymentService.getAllTransfers(1000),
    marketplacePaymentService.getAllReversals(1000),
    marketplacePaymentService.getAllOwnerRouteAccounts(),
    commissionService.getPlatformSettings(),
    commissionService.getAllOwnerOverrides(),
    commissionService.getCommissionHistory(undefined, 200),
    marketplacePaymentService.getReconciliationDiscrepancies('open'),
    commissionService.getFinancialAuditLogs(200),
  ]);

  const profileMap = new Map(profiles.map((p) => [p.id, p]));
  const bookingMap = new Map(bookings.map((b) => [b.id, b]));
  const spaceMap = new Map(spaces.map((s) => [s.id, s]));

  const ledgerByBooking = new Map<string, (typeof paymentLedgers)[number]>();
  for (const pl of paymentLedgers) {
    if (!ledgerByBooking.has(pl.booking_id)) ledgerByBooking.set(pl.booking_id, pl);
  }
  const transferByBooking = new Map<string, (typeof transfers)[number]>();
  for (const tr of transfers) {
    if (!transferByBooking.has(tr.booking_id)) transferByBooking.set(tr.booking_id, tr);
  }

  const enrichedRefunds = refunds.map((r) => {
    const bk = r.booking || bookingMap.get(r.booking_id);
    const custId = bk?.customer_id || '';
    const cust = custId ? profileMap.get(custId) : undefined;
    return {
      ...r,
      customerIdResolved: custId,
      customerFullName: cust?.full_name || bk?.customer_display_name || 'Customer',
      customerEmail: cust?.email || null,
      customerPhone: cust?.phone || null,
      customerPublicId: cust?.customer_public_id || bk?.customer_public_id || custId,
    };
  });

  const transactions = bookings.map((b) => {
    const pl = ledgerByBooking.get(b.id);
    const tr = transferByBooking.get(b.id);
    const cust = profileMap.get(b.customer_id);
    const owner = profileMap.get(b.provider_id);
    const sp = spaceMap.get(b.space_id);
    const pct =
      pl?.commission_percentage ??
      b.commission_percentage ??
      (b.commission_rate !== undefined && b.commission_rate !== null
        ? Number((b.commission_rate * 100).toFixed(2))
        : commissionSettings.default_commission_percentage);
    const split = calculateMarketplaceSplitPaise(
      pl?.gross_amount_paise ?? b.gross_amount_paise ?? inrToPaise(b.total_amount),
      pct
    );

    return {
      bookingId: b.id,
      bookingReference: b.booking_reference,
      customerId: b.customer_id,
      customerName: cust?.full_name || b.customer_display_name || 'Customer',
      customerPublicId: cust?.customer_public_id || b.customer_public_id || b.customer_id.slice(0, 8),
      ownerId: b.provider_id,
      ownerName: owner?.full_name || b.owner_public_id || 'Owner',
      ownerPublicId: b.owner_public_id || b.provider_id.slice(0, 8),
      spaceTitle: sp?.title || b.space?.title || b.space_id,
      razorpayOrderId: pl?.razorpay_order_id || '',
      razorpayPaymentId: pl?.razorpay_payment_id || '',
      razorpayTransferId: tr?.razorpay_transfer_id || '',
      grossAmountInr: split.grossAmountInr,
      commissionPercentage: split.commissionPercentage,
      platformCommissionInr: split.platformCommissionInr,
      ownerShareInr: split.ownerShareInr,
      gatewayChargesInr:
        ((pl?.gateway_fee_paise || 0) + (pl?.gateway_tax_paise || 0)) / 100,
      routeChargesInr: ((pl?.route_fee_paise || 0) + (pl?.route_tax_paise || 0)) / 100,
      paymentStatus: pl?.payment_status || b.payment_status || 'pending',
      transferStatus: tr?.on_hold && tr?.transfer_status === 'pending'
        ? 'on_hold'
        : tr?.transfer_status || 'not_initiated',
      settlementStatus: tr?.settlement_status || 'not_settled',
      bookingStatus: b.status,
      createdAt: b.created_at,
    };
  });

  // Compute Route & fee dashboard totals
  const gatewayFeeTotalInr =
    paymentLedgers.reduce((s, p) => s + Number(p.gateway_fee_paise || 0) + Number(p.gateway_tax_paise || 0), 0) /
    100;
  const routeFeeTotalInr =
    paymentLedgers.reduce((s, p) => s + Number(p.route_fee_paise || 0) + Number(p.route_tax_paise || 0), 0) /
    100;
  const pendingSettlementsInr =
    transfers
      .filter((t) => t.settlement_status !== 'settled' && t.transfer_status !== 'failed' && t.transfer_status !== 'reversed')
      .reduce((s, t) => s + Number(t.amount_paise || 0), 0) / 100;
  const completedSettlementsInr =
    transfers
      .filter((t) => t.settlement_status === 'settled')
      .reduce((s, t) => s + Number(t.amount_paise || 0), 0) / 100;
  const failedTransfersInr =
    transfers
      .filter((t) => t.transfer_status === 'failed' || t.settlement_status === 'failed')
      .reduce((s, t) => s + Number(t.amount_paise || 0), 0) / 100;
  const reversedTransfersInr =
    reversals
      .filter((r) => r.status !== 'failed')
      .reduce((s, r) => s + Number(r.amount_paise || 0), 0) / 100;

  const hostStatsMap = new Map<string, { gross: number; commission: number; payout: number }>();
  for (const b of bookings) {
    if (!['confirmed', 'active', 'completed'].includes(b.status)) continue;
    const cur = hostStatsMap.get(b.provider_id) || { gross: 0, commission: 0, payout: 0 };
    cur.gross += Number(b.total_amount || 0);
    cur.commission += Number(b.platform_fee || 0);
    cur.payout += Number(b.provider_payout_amount || 0);
    hostStatsMap.set(b.provider_id, cur);
  }

  const overrideMap = new Map(ownerOverrides.map((o) => [o.owner_id, o]));
  const routeAccountMap = new Map(routeAccounts.map((a) => [a.owner_id, a]));

  const hostCommissionRows = providerProfiles
    .map((prov) => {
      const prof = profileMap.get(prov.id);
      if (!prof || prof.role !== 'provider') return null;
      const stats = hostStatsMap.get(prov.id) || { gross: 0, commission: 0, payout: 0 };
      const ov = overrideMap.get(prov.id);
      const ra = routeAccountMap.get(prov.id);
      return {
        hostId: prov.id,
        ownerPublicId: prov.owner_public_id || prov.id.slice(0, 12),
        ownerName: prov.business_name || prof.full_name,
        contactName: prof.full_name,
        email: prof.email || null,
        phone: prof.phone || null,
        commissionRate: ov?.is_active ? ov.commission_percentage / 100 : (prov.commission_rate ?? commissionSettings.default_commission_percentage / 100),
        isCustomRate: Boolean(ov),
        overrideActive: ov?.is_active ?? false,
        consentStatus: ov?.consent_status || 'not_required',
        effectiveFrom: ov?.effective_from || null,
        grossBookingVolume: Math.round(stats.gross * 100) / 100,
        adminCommissionGenerated: Math.round(stats.commission * 100) / 100,
        hostEarnings: Math.round(stats.payout * 100) / 100,
        unpaidBalance: 0,
        routeAccountId: ra?.razorpay_linked_account_id || null,
        routeOnboardingStatus: ra?.onboarding_status || 'NOT_STARTED',
        routeActivationStatus: ra?.activation_status || 'NOT_STARTED',
      };
    })
    .filter((row): row is NonNullable<typeof row> => Boolean(row));

  const routeCfg = getRazorpayRouteConfig();

  return (
    <PaymentsClient
      initialSummary={{
        ...summary,
        totalGatewayChargesInr: Math.round(gatewayFeeTotalInr * 100) / 100,
        totalRouteChargesInr: Math.round(routeFeeTotalInr * 100) / 100,
        pendingSettlementsInr: Math.round(pendingSettlementsInr * 100) / 100,
        completedSettlementsInr: Math.round(completedSettlementsInr * 100) / 100,
        failedTransfersInr: Math.round(failedTransfersInr * 100) / 100,
        reversedTransfersInr: Math.round(reversedTransfersInr * 100) / 100,
        openDiscrepanciesCount: openDiscrepancies.length,
      }}
      initialTransactions={transactions}
      initialLedger={ledger}
      initialRefunds={enrichedRefunds}
      initialHostRows={hostCommissionRows}
      commissionSettings={commissionSettings}
      commissionHistory={commissionHistory}
      auditLogs={auditLogs}
      isSuperAdmin={hasPermission(session, 'finance:manage_global_commission')}
      canManageOwnerCommission={hasPermission(session, 'finance:manage_owner_commission')}
      routeStatus={{
        routeEnabled: routeCfg.routeEnabled,
        mode: routeCfg.mode,
        isConfigured: routeCfg.isConfigured,
      }}
    />
  );
}
