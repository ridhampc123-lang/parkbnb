'use client';

import { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PaginationControls, paginateItems } from '@/components/ui/pagination-controls';
import {
  Booking,
  FinancialLedgerEntry,
  OwnerCommissionOverride,
  OwnerRouteAccount,
  OwnerTransferRecord,
  PaymentLedgerRecord,
  ProviderProfile,
  TransferReversalRecord,
} from '@/types/database';
import {
  respondToOwnerCommissionConsentAction,
  syncOwnerRouteAccountAction,
} from '@/server/actions/payment-route-actions';
import {
  IndianRupee,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  Lock,
  Clock,
  RefreshCw,
  ArrowUpRight,
  RotateCcw,
  Percent,
  XCircle,
} from 'lucide-react';

function getActivationBadge(status?: string) {
  switch (status) {
    case 'ACTIVE':
      return { cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', label: 'ACTIVE (Route Ready)' };
    case 'UNDER_REVIEW':
      return { cls: 'bg-amber-50 text-amber-700 border-amber-200', label: 'UNDER REVIEW' };
    case 'NEEDS_INFORMATION':
      return { cls: 'bg-orange-50 text-orange-700 border-orange-200', label: 'NEEDS INFORMATION' };
    case 'PENDING':
      return { cls: 'bg-blue-50 text-blue-700 border-blue-200', label: 'PENDING ACTIVATION' };
    case 'REJECTED':
    case 'SUSPENDED':
      return { cls: 'bg-red-50 text-red-700 border-red-200', label: status };
    default:
      return { cls: 'bg-slate-100 text-slate-700 border-slate-200', label: 'NOT STARTED' };
  }
}

export function EarningsClient({
  provider,
  bookings,
  transfers,
  paymentLedgers,
  reversals,
  routeAccount,
  effectiveCommissionPercentage,
  commissionSource,
  ownerOverride,
  routeEnabled,
  routeMode,
}: {
  provider?: ProviderProfile;
  ledger: FinancialLedgerEntry[];
  bookings: Booking[];
  transfers: OwnerTransferRecord[];
  paymentLedgers: PaymentLedgerRecord[];
  reversals: TransferReversalRecord[];
  routeAccount: OwnerRouteAccount | null;
  effectiveCommissionPercentage: number;
  commissionSource: 'owner_override' | 'global_default';
  ownerOverride: OwnerCommissionOverride | null;
  routeEnabled: boolean;
  routeMode: 'test' | 'live' | 'unconfigured';
}) {
  const router = useRouter();
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [syncing, setSyncing] = useState(false);
  const [consentBusy, setConsentBusy] = useState<'accept' | 'decline' | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const metrics = useMemo(() => {
    const confirmedBookings = bookings.filter((b) =>
      ['confirmed', 'active', 'completed'].includes(b.status)
    );

    const totalGrossInr = confirmedBookings.reduce((sum, b) => sum + Number(b.total_amount || 0), 0);
    const totalEarningsInr = confirmedBookings.reduce(
      (sum, b) => sum + Number(b.provider_payout_amount || 0),
      0
    );

    // Distinct buckets directly backed by OwnerTransferRecord settlement/transfer statuses
    const pendingEarningsPaise = transfers
      .filter((t) => t.transfer_status === 'pending_account' || t.transfer_status === 'pending_route_approval')
      .reduce((sum, t) => sum + Number(t.amount_paise || 0), 0);

    const onHoldTransfersPaise = transfers
      .filter(
        (t) =>
          t.on_hold &&
          !['failed', 'reversed', 'partially_reversed', 'cancelled', 'pending_account', 'pending_route_approval'].includes(
            t.transfer_status
          )
      )
      .reduce((sum, t) => sum + Number(t.amount_paise || 0), 0);

    const processingTransfersPaise = transfers
      .filter(
        (t) =>
          !t.on_hold &&
          t.settlement_status !== 'settled' &&
          ['pending', 'created', 'processed'].includes(t.transfer_status) &&
          t.transfer_status !== 'failed'
      )
      .reduce((sum, t) => sum + Number(t.amount_paise || 0), 0);

    const settledEarningsPaise = transfers
      .filter((t) => t.settlement_status === 'settled')
      .reduce((sum, t) => sum + Number(t.amount_paise || 0), 0);

    const failedTransfersPaise = transfers
      .filter((t) => t.transfer_status === 'failed' || t.settlement_status === 'failed')
      .reduce((sum, t) => sum + Number(t.amount_paise || 0), 0);

    const reversedTransfersPaise =
      reversals.length > 0
        ? reversals
            .filter((r) => r.status !== 'failed')
            .reduce((sum, r) => sum + Number(r.amount_paise || 0), 0)
        : transfers
            .filter((t) => t.transfer_status === 'reversed' || t.transfer_status === 'partially_reversed')
            .reduce((sum, t) => sum + Number(t.amount_paise || 0), 0);

    // Count bookings confirmed where transfer hasn't even been queued yet (legacy or pending)
    const transferredBookingIds = new Set(transfers.map((t) => t.booking_id));
    const unlinkedEarningsInr = confirmedBookings
      .filter((b) => !transferredBookingIds.has(b.id))
      .reduce((sum, b) => sum + Number(b.provider_payout_amount || 0), 0);

    return {
      totalGrossInr: Math.round(totalGrossInr * 100) / 100,
      totalEarningsInr: Math.round(totalEarningsInr * 100) / 100,
      pendingEarningsInr: Math.round((pendingEarningsPaise / 100 + unlinkedEarningsInr) * 100) / 100,
      onHoldInr: Math.round((onHoldTransfersPaise / 100) * 100) / 100,
      processingInr: Math.round((processingTransfersPaise / 100) * 100) / 100,
      settledInr: Math.round((settledEarningsPaise / 100) * 100) / 100,
      failedInr: Math.round((failedTransfersPaise / 100) * 100) / 100,
      reversedInr: Math.round((reversedTransfersPaise / 100) * 100) / 100,
    };
  }, [bookings, transfers, reversals]);

  const bookingMap = useMemo(() => new Map(bookings.map((b) => [b.id, b])), [bookings]);
  const ledgerByBooking = useMemo(() => {
    const m = new Map<string, PaymentLedgerRecord>();
    for (const l of paymentLedgers) {
      if (!m.has(l.booking_id)) m.set(l.booking_id, l);
    }
    return m;
  }, [paymentLedgers]);

  const filteredTransfers = useMemo(() => {
    return transfers.filter((t) => {
      if (statusFilter === 'all') return true;
      if (statusFilter === 'pending_account')
        return t.transfer_status === 'pending_account' || t.transfer_status === 'pending_route_approval';
      if (statusFilter === 'on_hold') return t.on_hold && t.transfer_status === 'pending';
      if (statusFilter === 'processing')
        return !t.on_hold && t.settlement_status !== 'settled' && t.transfer_status !== 'failed';
      if (statusFilter === 'settled') return t.settlement_status === 'settled';
      if (statusFilter === 'failed') return t.transfer_status === 'failed' || t.settlement_status === 'failed';
      if (statusFilter === 'reversed')
        return t.transfer_status === 'reversed' || t.transfer_status === 'partially_reversed';
      return true;
    });
  }, [transfers, statusFilter]);

  useEffect(() => {
    setPage(1);
  }, [statusFilter]);

  const paginatedTransfers = useMemo(
    () => paginateItems(filteredTransfers, page, pageSize),
    [filteredTransfers, page, pageSize]
  );

  async function handleSyncRoute() {
    setSyncing(true);
    setFeedback(null);
    const res = await syncOwnerRouteAccountAction();
    setSyncing(false);
      if ('account' in res && res.account) {
        setFeedback({
          type: 'success',
          text: `Synced Route Account status: ${res.account.activation_status || 'NOT_STARTED'}`,
        });
        router.refresh();
      } else {
        setFeedback({ type: 'error', text: res.error || 'Sync failed.' });
      }
  }

  async function handleConsentDecision(decision: 'accept' | 'decline') {
    setConsentBusy(decision);
    setFeedback(null);
    const res = await respondToOwnerCommissionConsentAction({ decision });
    setConsentBusy(null);
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else {
      setFeedback({
        type: 'success',
        text:
          decision === 'accept'
            ? 'Updated commission terms accepted and scheduled for future eligible bookings.'
            : 'Proposed commission increase declined; your existing commission rate remains unchanged.',
      });
      router.refresh();
    }
  }

  const activationBadge = getActivationBadge(routeAccount?.activation_status);
  const hasPendingConsent = ownerOverride?.consent_status === 'pending_owner_consent';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-foreground">
            Owner Earnings &amp; Razorpay Route Settlements
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            Track gross booking revenue, ParkXora commission, held transfers, processing payouts, and confirmed bank settlements.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleSyncRoute}
            disabled={syncing}
            className="px-3.5 py-2 bg-surface hover:bg-surface-muted border border-border rounded-control text-xs font-bold flex items-center gap-1.5 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            <span>Sync Route Status</span>
          </button>

          <Link
            href="/host/onboarding"
            className="px-3.5 py-2 bg-primary hover:bg-primary-hover text-white rounded-control text-xs font-bold flex items-center gap-1.5 shadow-xs transition-colors"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Route KYC &amp; Bank Setup</span>
          </Link>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-control text-xs font-semibold flex items-center gap-2 border ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Owner Commission Consent Prompt when Platform Proposes a Rate Increase */}
      {hasPendingConsent && ownerOverride && (
        <div className="p-4 sm:p-5 rounded-card bg-amber-50 border-2 border-amber-300 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-amber-900 font-bold text-sm">
                <Percent className="w-4 h-4" />
                <span>Action Required: Updated Commission Agreement Pending Your Consent</span>
              </div>
              <p className="text-xs text-amber-800 leading-relaxed">
                ParkXora proposed updating your owner-specific commission to{' '}
                <strong>{ownerOverride.commission_percentage.toFixed(2)}%</strong> (your share becomes{' '}
                <strong>{(100 - ownerOverride.commission_percentage).toFixed(2)}%</strong>, e.g.,{' '}
                ₹{((500 * (100 - ownerOverride.commission_percentage)) / 100).toFixed(2)} on a ₹500 booking) starting{' '}
                {new Date(ownerOverride.effective_from).toLocaleString('en-IN')}. Existing bookings are never changed.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={consentBusy !== null}
                onClick={() => handleConsentDecision('decline')}
                className="px-3.5 py-2 rounded-control border border-amber-400 bg-white hover:bg-amber-100 text-amber-900 text-xs font-bold disabled:opacity-50"
              >
                {consentBusy === 'decline' ? 'Declining...' : 'Decline'}
              </button>
              <button
                type="button"
                disabled={consentBusy !== null}
                onClick={() => handleConsentDecision('accept')}
                className="px-3.5 py-2 rounded-control bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
              >
                {consentBusy === 'accept' ? 'Accepting...' : 'Accept & Activate'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Linked Account & Route Mode Status Strip */}
      <div className="bg-surface rounded-card p-4 sm:p-5 border border-border shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-foreground uppercase tracking-wider">
              Razorpay Route Linked Account
            </span>
            <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${activationBadge.cls}`}>
              {activationBadge.label}
            </span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-surface-muted border border-border text-muted-foreground">
              Mode: {routeMode.toUpperCase()} {!routeEnabled && '(Pending Route Approval)'}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            {routeAccount?.razorpay_linked_account_id
              ? `Linked Account ID: ${routeAccount.razorpay_linked_account_id}`
              : 'No Linked Account provisioned yet.'}{' '}
            • Effective Commission: <strong>{effectiveCommissionPercentage.toFixed(2)}%</strong> (
            {commissionSource === 'owner_override' ? 'Custom Owner Agreement' : 'Platform Default'}) • Bank:{' '}
            {provider?.bank_account_number ? provider.bank_account_number : 'Not configured'}
          </p>
        </div>

        <Link
          href="/host/onboarding"
          className="text-xs font-bold text-primary hover:underline flex items-center gap-1 shrink-0"
        >
          <span>Manage KYC &amp; Route Account</span>
          <ArrowUpRight className="w-3.5 h-3.5" />
        </Link>
      </div>

      {/* 7 Required Settlement & Earnings Buckets */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-surface rounded-card p-4 border border-border shadow-xs">
          <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
            <span>Total Net Earnings</span>
            <IndianRupee className="w-4 h-4 text-primary" />
          </div>
          <div className="text-2xl font-black text-foreground mt-1.5 font-mono">
            ₹{metrics.totalEarningsInr.toFixed(2)}
          </div>
          <p className="text-[11px] text-muted-foreground mt-1">
            From ₹{metrics.totalGrossInr.toFixed(2)} gross customer payments
          </p>
        </div>

        <div className="bg-surface rounded-card p-4 border border-border shadow-xs">
          <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
            <span>Pending Earnings</span>
            <Clock className="w-4 h-4 text-slate-600" />
          </div>
          <div className="text-2xl font-black text-slate-700 mt-1.5 font-mono">
            ₹{metrics.pendingEarningsInr.toFixed(2)}
          </div>
          <p className="text-[11px] text-muted-foreground mt-1">
            Awaiting Route KYC activation or Route approval
          </p>
        </div>

        <div className="bg-surface rounded-card p-4 border border-amber-200 bg-amber-50/30 shadow-xs">
          <div className="flex items-center justify-between text-xs font-semibold text-amber-800">
            <span>On-Hold Transfers</span>
            <Lock className="w-4 h-4 text-amber-600" />
          </div>
          <div className="text-2xl font-black text-amber-700 mt-1.5 font-mono">
            ₹{metrics.onHoldInr.toFixed(2)}
          </div>
          <p className="text-[11px] text-amber-700/80 mt-1">
            Held in Razorpay Route until booking completion
          </p>
        </div>

        <div className="bg-surface rounded-card p-4 border border-blue-200 bg-blue-50/30 shadow-xs">
          <div className="flex items-center justify-between text-xs font-semibold text-blue-800">
            <span>Processing Transfers</span>
            <RefreshCw className="w-4 h-4 text-blue-600" />
          </div>
          <div className="text-2xl font-black text-blue-700 mt-1.5 font-mono">
            ₹{metrics.processingInr.toFixed(2)}
          </div>
          <p className="text-[11px] text-blue-700/80 mt-1">
            Hold released; awaiting Razorpay bank confirmation
          </p>
        </div>

        <div className="bg-surface rounded-card p-4 border border-emerald-200 bg-emerald-50/30 shadow-xs">
          <div className="flex items-center justify-between text-xs font-semibold text-emerald-800">
            <span>Successfully Settled</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-2xl font-black text-emerald-700 mt-1.5 font-mono">
            ₹{metrics.settledInr.toFixed(2)}
          </div>
          <p className="text-[11px] text-emerald-700/80 mt-1">
            Confirmed settled by Razorpay webhooks/APIs
          </p>
        </div>

        <div className="bg-surface rounded-card p-4 border border-red-200 bg-red-50/30 shadow-xs">
          <div className="flex items-center justify-between text-xs font-semibold text-red-800">
            <span>Failed Transfers</span>
            <XCircle className="w-4 h-4 text-red-600" />
          </div>
          <div className="text-2xl font-black text-red-700 mt-1.5 font-mono">
            ₹{metrics.failedInr.toFixed(2)}
          </div>
          <p className="text-[11px] text-red-700/80 mt-1">
            Requires Route remediation or admin retry
          </p>
        </div>

        <div className="bg-surface rounded-card p-4 border border-purple-200 bg-purple-50/30 shadow-xs sm:col-span-2">
          <div className="flex items-center justify-between text-xs font-semibold text-purple-800">
            <span>Reversed Transfers (Refunds / Cancellations)</span>
            <RotateCcw className="w-4 h-4 text-purple-600" />
          </div>
          <div className="text-2xl font-black text-purple-700 mt-1.5 font-mono">
            ₹{metrics.reversedInr.toFixed(2)}
          </div>
          <p className="text-[11px] text-purple-700/80 mt-1">
            Owner share reclaimed via Razorpay Route reversal matching verified customer refunds
          </p>
        </div>
      </div>

      {/* Transfer & Settlement Ledger Table */}
      <div className="bg-surface rounded-card border border-border shadow-xs overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-foreground">
              Transfer &amp; Settlement History ({filteredTransfers.length})
            </h2>
            <p className="text-[11px] text-muted-foreground">
              Shows gross booking value, frozen commission percentage, net owner share, Route hold status, and verified settlement state.
            </p>
          </div>

          <div className="flex flex-wrap gap-1.5 text-xs font-semibold">
            {[
              { id: 'all', label: 'All' },
              { id: 'pending_account', label: 'Pending' },
              { id: 'on_hold', label: 'On Hold' },
              { id: 'processing', label: 'Processing' },
              { id: 'settled', label: 'Settled' },
              { id: 'failed', label: 'Failed' },
              { id: 'reversed', label: 'Reversed' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3 py-1.5 rounded-control transition-colors ${
                  statusFilter === tab.id
                    ? 'bg-primary text-white font-bold'
                    : 'bg-surface-muted text-muted-foreground hover:text-foreground'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-surface-muted border-b border-border text-muted-foreground uppercase tracking-wider text-[10px]">
                <th className="py-3 px-4 font-bold">Date</th>
                <th className="py-3 px-4 font-bold">Booking Ref</th>
                <th className="py-3 px-4 font-bold">Route Transfer ID</th>
                <th className="py-3 px-4 font-bold text-right">Gross Value</th>
                <th className="py-3 px-4 font-bold text-right">Commission</th>
                <th className="py-3 px-4 font-bold text-right">Net Owner Share</th>
                <th className="py-3 px-4 font-bold">Transfer State</th>
                <th className="py-3 px-4 font-bold">Settlement Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredTransfers.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-muted-foreground">
                    No Route transfer records match the current filter.
                  </td>
                </tr>
              ) : (
                paginatedTransfers.items.map((trf) => {
                  const bk = bookingMap.get(trf.booking_id);
                  const payLedger = ledgerByBooking.get(trf.booking_id);
                  const grossInr = payLedger
                    ? payLedger.gross_amount_paise / 100
                    : Number(bk?.total_amount || 0);
                  const commPct = payLedger
                    ? payLedger.commission_percentage
                    : bk?.commission_percentage ?? effectiveCommissionPercentage;

                  return (
                    <tr key={trf.id} className="hover:bg-surface-muted/40 transition-colors">
                      <td className="py-3 px-4 text-muted-foreground whitespace-nowrap">
                        {new Date(trf.created_at).toLocaleDateString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </td>
                      <td className="py-3 px-4 font-mono font-semibold text-foreground">
                        {bk?.booking_reference || trf.booking_id.slice(0, 8)}
                      </td>
                      <td className="py-3 px-4 font-mono text-muted-foreground">
                        {trf.razorpay_transfer_id || 'Awaiting Route ID'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-foreground">
                        ₹{grossInr.toFixed(2)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-muted-foreground">
                        {Number(commPct).toFixed(2)}%
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-emerald-700">
                        ₹{(trf.amount_paise / 100).toFixed(2)}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                            trf.transfer_status === 'failed'
                              ? 'bg-red-50 text-red-700 border-red-200'
                              : trf.transfer_status === 'reversed' || trf.transfer_status === 'partially_reversed'
                                ? 'bg-purple-50 text-purple-700 border-purple-200'
                                : trf.on_hold
                                  ? 'bg-amber-50 text-amber-700 border-amber-200'
                                  : 'bg-blue-50 text-blue-700 border-blue-200'
                          }`}
                        >
                          {trf.on_hold && trf.transfer_status === 'pending'
                            ? 'on hold'
                            : trf.transfer_status.replace(/_/g, ' ')}
                        </span>
                        {trf.failure_reason && (
                          <div className="text-[10px] text-red-600 mt-0.5 max-w-[200px] truncate">
                            {trf.failure_reason}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                            trf.settlement_status === 'settled'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : trf.settlement_status === 'failed'
                                ? 'bg-red-50 text-red-700 border-red-200'
                                : 'bg-slate-100 text-slate-700 border-slate-200'
                          }`}
                        >
                          {trf.settlement_status.replace(/_/g, ' ')}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <PaginationControls
          currentPage={paginatedTransfers.page}
          totalItems={paginatedTransfers.totalItems}
          pageSize={paginatedTransfers.pageSize}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          pageSizeOptions={[15, 25, 50]}
          itemLabel="transfers"
          className="rounded-none border-x-0 border-b-0"
        />
      </div>
    </div>
  );
}
