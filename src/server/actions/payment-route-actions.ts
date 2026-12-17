'use server';

import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { hasPermission } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { commissionService, calculateMarketplaceSplitPaise, inrToPaise } from '@/lib/payments/commission-engine';
import { marketplacePaymentService } from '@/lib/payments/marketplace-payment-service';
import { checkFinancialRateLimit } from '@/lib/payments/rate-limit';
import { getRazorpayRouteConfig } from '@/lib/payments/razorpay-route';

function escapeCsvCell(val: unknown): string {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export async function updateGlobalCommissionAction(params: {
  newPercentage: number;
  reason: string;
  effectiveFrom?: string;
  confirmed: boolean;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { success: false, error: 'Authentication required.' };
  }
  const rl = checkFinancialRateLimit(`global_commission:${session.user.id}`, 10, 60_000);
  if (!rl.allowed) return { success: false, error: 'Rate limit exceeded for commission updates. Wait 1 minute.' };

  if (!hasPermission(session, 'finance:manage_global_commission')) {
    return { success: false, error: 'Forbidden: Only Super Admin users can modify the global platform commission.' };
  }

  const res = await commissionService.updateGlobalCommissionRate({
    actorId: session.user.id,
    actorRole: session.role,
    actorEmail: session.profile?.email || 'superadmin@parkbnb.in',
    newPercentage: Number(params.newPercentage),
    reason: params.reason,
    effectiveFrom: params.effectiveFrom,
    confirmed: params.confirmed,
  });

  if (res.success) {
    repository.invalidateAdminMetricsCache();
    revalidatePath('/admin/payments');
    revalidatePath('/admin/settings');
    revalidatePath('/admin');
  }
  return res;
}

export async function updateMaxCommissionPolicyAction(params: {
  maxPercentage: number;
  reason: string;
  confirmed: boolean;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { success: false, error: 'Authentication required.' };
  }
  if (!params.confirmed) {
    return { success: false, error: 'Explicit confirmation is required before updating maximum policy.' };
  }
  if (!hasPermission(session, 'finance:manage_global_commission')) {
    return { success: false, error: 'Forbidden: Only Super Admin users can modify maximum commission policy.' };
  }

  const res = await commissionService.updateMaxCommissionPolicy({
    actorId: session.user.id,
    actorRole: session.role,
    actorEmail: session.profile?.email || 'superadmin@parkbnb.in',
    maxPercentage: Number(params.maxPercentage),
    reason: params.reason,
  });

  if (res.success) {
    revalidatePath('/admin/payments');
    revalidatePath('/admin/settings');
  }
  return res;
}

export async function setOwnerCommissionOverrideAction(params: {
  ownerId: string;
  commissionPercentage: number;
  reason: string;
  effectiveFrom?: string;
  confirmed: boolean;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { success: false, error: 'Authentication required.' };
  }
  const rl = checkFinancialRateLimit(`owner_commission:${session.user.id}`, 20, 60_000);
  if (!rl.allowed) return { success: false, error: 'Rate limit exceeded for owner commission overrides.' };

  if (!hasPermission(session, 'finance:manage_owner_commission')) {
    return { success: false, error: 'Forbidden: Explicitly authorized finance admin permission required.' };
  }

  const res = await commissionService.setOwnerCommissionOverride({
    actorId: session.user.id,
    actorRole: session.role,
    actorEmail: session.profile?.email || 'admin@parkbnb.in',
    ownerId: params.ownerId,
    newPercentage: Number(params.commissionPercentage),
    reason: params.reason,
    effectiveFrom: params.effectiveFrom,
    confirmed: params.confirmed,
  });

  if (res.success) {
    repository.invalidateAdminMetricsCache();
    revalidatePath('/admin/payments');
    revalidatePath(`/admin/hosts/${params.ownerId}`);
    revalidatePath('/host/earnings');
  }
  return {
    ...res,
    requiresOwnerConsent: res.pendingConsent ?? false,
  };
}

export async function toggleOwnerCommissionOverrideAction(params: {
  ownerId: string;
  isActive: boolean;
  reason: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { success: false, error: 'Authentication required.' };
  }
  if (!hasPermission(session, 'finance:manage_owner_commission')) {
    return { success: false, error: 'Forbidden: Explicitly authorized finance admin permission required.' };
  }

  const res = await commissionService.toggleOwnerCommissionOverride({
    actorId: session.user.id,
    actorRole: session.role,
    actorEmail: session.profile?.email || 'admin@parkbnb.in',
    ownerId: params.ownerId,
    isActive: params.isActive,
    reason: params.reason,
  });

  if (res.success) {
    repository.invalidateAdminMetricsCache();
    revalidatePath('/admin/payments');
    revalidatePath(`/admin/hosts/${params.ownerId}`);
    revalidatePath('/host/earnings');
  }
  return res;
}

export async function respondToOwnerCommissionConsentAction(params: {
  decision: 'accept' | 'decline';
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { success: false, error: 'Authentication required.' };
  }
  const res = await commissionService.respondToOwnerCommissionConsent({
    ownerId: session.user.id,
    accept: params.decision === 'accept',
    actorEmail: session.profile?.email || 'owner@parkbnb.in',
  });
  if (res.success) {
    revalidatePath('/host/earnings');
    revalidatePath('/admin/payments');
    revalidatePath(`/admin/hosts/${session.user.id}`);
  }
  return res;
}

export async function onboardOwnerRouteAccountAction(params: {
  ownerId?: string;
  legalBusinessName: string;
  businessType: 'individual' | 'proprietorship' | 'partnership' | 'private_limited' | 'public_limited' | 'llp';
  contactName: string;
  email: string;
  phone: string;
  pan: string;
  gst?: string;
  bankAccountNumber: string;
  bankIfsc: string;
  beneficiaryName: string;
  street1: string;
  city: string;
  state: string;
  postalCode: string;
  tncAccepted: boolean;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { success: false, error: 'Authentication required.' };
  }
  const rl = checkFinancialRateLimit(`route_onboard:${session.user.id}`, 5, 60_000);
  if (!rl.allowed) return { success: false, error: 'Rate limit exceeded for onboarding calls.' };

  const targetOwnerId = params.ownerId || session.user.id;
  const isOwnerSelf = targetOwnerId === session.user.id;
  const isAuthorizedAdmin = hasPermission(session, 'finance:manage_route_accounts');

  if (!isOwnerSelf && !isAuthorizedAdmin) {
    return { success: false, error: 'Forbidden: Cannot onboard or modify another owner Linked Account.' };
  }

  if (!params.tncAccepted) {
    return { success: false, error: 'Owner acceptance of Razorpay Route terms & conditions is required.' };
  }

  const res = await marketplacePaymentService.onboardOwnerRouteAccount({
    ownerId: targetOwnerId,
    actorId: session.user.id,
    actorRole: session.role,
    input: {
      legalBusinessName: params.legalBusinessName,
      businessType: params.businessType,
      contactName: params.contactName,
      email: params.email,
      phone: params.phone,
      pan: params.pan,
      gst: params.gst,
      bankAccountNumber: params.bankAccountNumber,
      bankIfscCode: params.bankIfsc,
      beneficiaryName: params.beneficiaryName,
      street1: params.street1,
      city: params.city,
      state: params.state,
      postalCode: params.postalCode,
    },
  });

  if (res.success) {
    revalidatePath('/host/onboarding');
    revalidatePath('/host/earnings');
    revalidatePath('/admin/payments');
    revalidatePath(`/admin/hosts/${targetOwnerId}`);
  }
  return res;
}

export async function syncOwnerRouteAccountAction(params?: { ownerId?: string }) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { success: false, error: 'Authentication required.' };
  }
  const targetOwnerId = params?.ownerId || session.user.id;
  const isOwnerSelf = targetOwnerId === session.user.id;
  const isAuthorizedAdmin = hasPermission(session, 'finance:manage_route_accounts');
  if (!isOwnerSelf && !isAuthorizedAdmin) {
    return { success: false, error: 'Forbidden: Cannot inspect or sync another owner Linked Account.' };
  }

  const res = await marketplacePaymentService.syncOwnerRouteAccountStatus({
    ownerId: targetOwnerId,
    actorId: session.user.id,
    actorRole: session.role,
  });

  if (res.account) {
    revalidatePath('/host/onboarding');
    revalidatePath('/host/earnings');
    revalidatePath('/admin/payments');
    revalidatePath(`/admin/hosts/${targetOwnerId}`);
  }
  return res;
}

export async function retryRouteTransferForBookingAction(bookingId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  if (!hasPermission(session, 'finance:manage_route_accounts')) {
    return { error: 'Forbidden: Finance Admin permission required to retry Route transfers.' };
  }
  const rl = checkFinancialRateLimit(`route_transfer_retry:${session.user.id}`, 15, 60_000);
  if (!rl.allowed) return { error: 'Rate limit exceeded.' };

  const booking = await repository.getBookingById(bookingId);
  if (!booking) return { error: 'Booking not found.' };

  const ledgers = await marketplacePaymentService.getPaymentLedgerByBookingId(bookingId);
  if (ledgers.length === 0) {
    return { error: 'No verified payment ledger exists for this booking.' };
  }

  const results = [];
  for (const ledger of ledgers) {
    const trf = await marketplacePaymentService.ensureHeldRouteTransferForLedger({
      ledger,
      booking,
    });
    results.push(trf);
  }

  revalidatePath('/admin/payments');
  revalidatePath(`/admin/payments/${bookingId}`);
  revalidatePath('/host/earnings');
  return { success: true, transfers: results };
}

export async function releaseTransferHoldAdminAction(bookingId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  if (!hasPermission(session, 'finance:disburse_payouts')) {
    return { error: 'Forbidden: Finance disbursement authorization required.' };
  }
  const rl = checkFinancialRateLimit(`release_transfer_hold:${session.user.id}`, 15, 60_000);
  if (!rl.allowed) return { error: 'Rate limit exceeded.' };

  const booking = await repository.getBookingById(bookingId);
  if (!booking) return { error: 'Booking not found.' };

  if (booking.status !== 'completed') {
    return { error: 'Booking must be marked completed before releasing Route transfer hold.' };
  }

  const res = await marketplacePaymentService.releaseOwnerTransferOnBookingCompletion({
    booking,
    actorId: session.user.id,
    actorRole: session.role,
    verificationSource: 'admin_force_complete',
  });

  revalidatePath('/admin/payments');
  revalidatePath(`/admin/payments/${bookingId}`);
  revalidatePath('/host/earnings');
  return { success: true, ...res };
}

export async function runFinancialReconciliationAction() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  if (!hasPermission(session, 'finance:reconcile')) {
    return { error: 'Forbidden: Reconciliation permission required.' };
  }
  const rl = checkFinancialRateLimit(`reconcile:${session.user.id}`, 5, 60_000);
  if (!rl.allowed) return { error: 'Rate limit exceeded for reconciliation runs.' };

  const res = await marketplacePaymentService.runFinancialReconciliation({
    actorId: session.user.id,
    actorRole: session.role,
  });

  revalidatePath('/admin/payments');
  revalidatePath('/admin/payments/reconciliation');
  return { success: true, ...res };
}

export async function resolveReconciliationDiscrepancyAction(params: {
  discrepancyId: string;
  status: 'acknowledged' | 'resolved';
  resolutionNote: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  if (!hasPermission(session, 'finance:reconcile')) {
    return { error: 'Forbidden: Reconciliation permission required.' };
  }

  const res = await marketplacePaymentService.resolveDiscrepancy({
    discrepancyId: params.discrepancyId,
    actorId: session.user.id,
    actorRole: session.role,
    status: params.status,
    resolutionNote: params.resolutionNote,
  });

  if (res.success) {
    revalidatePath('/admin/payments/reconciliation');
    revalidatePath('/admin/payments');
  }
  return res;
}

export async function exportAdminPaymentTransactionsCsvAction(filters?: {
  ownerId?: string;
  customerId?: string;
  bookingId?: string;
  paymentStatus?: string;
  transferStatus?: string;
  settlementStatus?: string;
  dateFrom?: string;
  dateTo?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  if (!hasPermission(session, 'finance:manage_ledger')) {
    return { error: 'Forbidden: Finance Admin permission required for CSV export.' };
  }

  const [bookings, spaces, profiles, ledgers, transfers] = await Promise.all([
    repository.getAllBookings(),
    repository.getAllSpaces(),
    repository.getAllProfiles(),
    marketplacePaymentService.getAllPaymentLedger(1000),
    marketplacePaymentService.getAllTransfers(1000),
  ]);

  const spaceMap = new Map(spaces.map((s) => [s.id, s]));
  const profileMap = new Map(profiles.map((p) => [p.id, p]));
  const ledgerByBooking = new Map<string, (typeof ledgers)[number]>();
  for (const l of ledgers) {
    if (!ledgerByBooking.has(l.booking_id)) ledgerByBooking.set(l.booking_id, l);
  }
  const transferByBooking = new Map<string, (typeof transfers)[number]>();
  for (const t of transfers) {
    if (!transferByBooking.has(t.booking_id)) transferByBooking.set(t.booking_id, t);
  }

  const filtered = bookings.filter((b) => {
    if (filters?.ownerId && b.provider_id !== filters.ownerId) return false;
    if (filters?.customerId && b.customer_id !== filters.customerId) return false;
    if (
      filters?.bookingId &&
      b.id !== filters.bookingId &&
      !b.booking_reference.toLowerCase().includes(filters.bookingId.toLowerCase())
    )
      return false;
    const trf = transferByBooking.get(b.id);
    if (filters?.paymentStatus && (b.payment_status || 'pending') !== filters.paymentStatus) return false;
    if (filters?.transferStatus && (trf?.transfer_status || 'not_initiated') !== filters.transferStatus) return false;
    if (filters?.settlementStatus && (trf?.settlement_status || 'pending') !== filters.settlementStatus) return false;
    if (filters?.dateFrom && new Date(b.created_at) < new Date(filters.dateFrom)) return false;
    if (filters?.dateTo && new Date(b.created_at) > new Date(filters.dateTo)) return false;
    return true;
  });

  // Intentionally excludes bank account numbers, IFSC, UPI IDs, PAN, GSTIN, and KYC details
  const headers = [
    'Booking Reference',
    'Booking ID',
    'Customer Public Ref',
    'Owner Public Ref',
    'Parking Space',
    'Razorpay Order ID',
    'Razorpay Payment ID',
    'Route Transfer ID',
    'Gross Amount (INR)',
    'Commission (%)',
    'ParkXora Commission (INR)',
    'Owner Share (INR)',
    'Gateway Fee (INR)',
    'Route Fee (INR)',
    'Payment Status',
    'Transfer Status',
    'Settlement Status',
    'Booking Status',
    'Created At',
  ];

  const rows = filtered.map((b) => {
    const ledger = ledgerByBooking.get(b.id);
    const trf = transferByBooking.get(b.id);
    const space = spaceMap.get(b.space_id);
    const cust = profileMap.get(b.customer_id);
    const owner = profileMap.get(b.provider_id);
    const split = calculateMarketplaceSplitPaise(
      b.gross_amount_paise || inrToPaise(b.total_amount),
      b.commission_percentage ?? (b.commission_rate ? b.commission_rate * 100 : 10)
    );
    return [
      b.booking_reference,
      b.id,
      b.customer_public_id || cust?.full_name || 'Customer',
      b.owner_public_id || owner?.full_name || 'Owner',
      space?.title || b.space_id,
      ledger?.razorpay_order_id || '',
      ledger?.razorpay_payment_id || '',
      trf?.razorpay_transfer_id || '',
      (split.grossAmountPaise / 100).toFixed(2),
      split.commissionPercentage.toFixed(2),
      (split.platformCommissionPaise / 100).toFixed(2),
      (split.ownerSharePaise / 100).toFixed(2),
      ledger?.gateway_fee_paise ? (ledger.gateway_fee_paise / 100).toFixed(2) : '0.00',
      ledger?.route_fee_paise ? (ledger.route_fee_paise / 100).toFixed(2) : '0.00',
      ledger?.payment_status || b.payment_status || 'pending',
      trf?.transfer_status || 'not_initiated',
      trf?.settlement_status || 'pending',
      b.status,
      b.created_at,
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  await commissionService.recordFinancialAudit({
    actor_id: session.user.id,
    action: 'ADMIN_PAYMENTS_CSV_EXPORTED',
    entity_type: 'export',
    entity_id: `csv_${Date.now()}`,
    new_values: { rowCount: rows.length, filters: filters || {} },
    reason: 'Authorized finance admin exported masked payments CSV report',
  });

  const csvContent = [headers.map(escapeCsvCell).join(','), ...rows].join('\n');
  return {
    success: true,
    filename: `parkxora-payments-${new Date().toISOString().slice(0, 10)}.csv`,
    csv: csvContent,
    rowCount: rows.length,
    routeMode: getRazorpayRouteConfig().mode,
  };
}
