'use client';

import { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PaginationControls, paginateItems } from '@/components/ui/pagination-controls';
import {
  AdminCommissionSummary,
  CommissionHistoryEntry,
  FinancialAuditLogRecord,
  FinancialLedgerEntry,
  PlatformCommissionSettings,
  RefundEntity,
} from '@/types/database';
import {
  exportAdminPaymentTransactionsCsvAction,
  setOwnerCommissionOverrideAction,
  syncOwnerRouteAccountAction,
  toggleOwnerCommissionOverrideAction,
  updateGlobalCommissionAction,
  updateMaxCommissionPolicyAction,
} from '@/server/actions/payment-route-actions';
import {
  IndianRupee,
  TrendingUp,
  RotateCcw,
  Percent,
  CheckCircle2,
  AlertCircle,
  Download,
  ExternalLink,
  Scale,
  ShieldAlert,
  RefreshCw,
  FileText,
  Lock,
} from 'lucide-react';

interface EnrichedRefund extends RefundEntity {
  customerIdResolved?: string;
  customerFullName?: string;
  customerEmail?: string | null;
  customerPhone?: string | null;
  customerPublicId?: string;
}

interface AdminTransactionRow {
  bookingId: string;
  bookingReference: string;
  customerId: string;
  customerName: string;
  customerPublicId: string;
  ownerId: string;
  ownerName: string;
  ownerPublicId: string;
  spaceTitle: string;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpayTransferId: string;
  grossAmountInr: number;
  commissionPercentage: number;
  platformCommissionInr: number;
  ownerShareInr: number;
  gatewayChargesInr: number;
  routeChargesInr: number;
  paymentStatus: string;
  transferStatus: string;
  settlementStatus: string;
  bookingStatus: string;
  createdAt: string;
}

interface HostCommissionRow {
  hostId: string;
  ownerPublicId: string;
  ownerName: string;
  contactName: string;
  email: string | null;
  phone: string | null;
  commissionRate: number;
  isCustomRate: boolean;
  overrideActive: boolean;
  consentStatus: string;
  effectiveFrom: string | null;
  grossBookingVolume: number;
  adminCommissionGenerated: number;
  hostEarnings: number;
  unpaidBalance: number;
  routeAccountId: string | null;
  routeOnboardingStatus: string;
  routeActivationStatus: string;
}

interface ExtendedSummary extends AdminCommissionSummary {
  totalGatewayChargesInr: number;
  totalRouteChargesInr: number;
  pendingSettlementsInr: number;
  completedSettlementsInr: number;
  failedTransfersInr: number;
  reversedTransfersInr: number;
  openDiscrepanciesCount: number;
}

export function PaymentsClient({
  initialSummary,
  initialTransactions,
  initialLedger,
  initialRefunds,
  initialHostRows,
  commissionSettings,
  commissionHistory,
  auditLogs,
  isSuperAdmin,
  canManageOwnerCommission,
  routeStatus,
}: {
  initialSummary: ExtendedSummary;
  initialTransactions: AdminTransactionRow[];
  initialLedger: FinancialLedgerEntry[];
  initialRefunds: EnrichedRefund[];
  initialHostRows: HostCommissionRow[];
  commissionSettings: PlatformCommissionSettings;
  commissionHistory: CommissionHistoryEntry[];
  auditLogs: FinancialAuditLogRecord[];
  isSuperAdmin: boolean;
  canManageOwnerCommission: boolean;
  routeStatus: { routeEnabled: boolean; mode: 'test' | 'live' | 'unconfigured'; isConfigured: boolean };
}) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<'transactions' | 'commission' | 'route' | 'ledger' | 'audit'>('transactions');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Transaction Filters
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [customerFilter, setCustomerFilter] = useState('');
  const [ownerFilter, setOwnerFilter] = useState('');
  const [bookingFilter, setBookingFilter] = useState('');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState('');
  const [transferStatusFilter, setTransferStatusFilter] = useState('');
  const [settlementStatusFilter, setSettlementStatusFilter] = useState('');
  const [commissionFilter, setCommissionFilter] = useState('');
  const [txPage, setTxPage] = useState(1);
  const [txPageSize, setTxPageSize] = useState(15);

  // Global Commission Editor (Super Admin)
  const [globalPct, setGlobalPct] = useState<number>(commissionSettings.default_commission_percentage);
  const [globalReason, setGlobalReason] = useState('');
  const [globalEffectiveFrom, setGlobalEffectiveFrom] = useState('');
  const [globalConfirmed, setGlobalConfirmed] = useState(false);

  // Max Commission Cap Editor (Super Admin)
  const [maxPct, setMaxPct] = useState<number>(commissionSettings.max_commission_percentage);
  const [maxReason, setMaxReason] = useState('');
  const [maxConfirmed, setMaxConfirmed] = useState(false);

  // Owner Override Editor
  const [editingHost, setEditingHost] = useState<HostCommissionRow | null>(null);
  const [overridePct, setOverridePct] = useState<number>(10);
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideConfirmed, setOverrideConfirmed] = useState(false);

  // Ledger & Refunds Pagination
  const [ledgerPage, setLedgerPage] = useState(1);
  const [refundsPage, setRefundsPage] = useState(1);

  const filteredTransactions = useMemo(() => {
    return initialTransactions.filter((t) => {
      if (dateFrom && new Date(t.createdAt) < new Date(dateFrom)) return false;
      if (dateTo && new Date(t.createdAt) > new Date(dateTo)) return false;
      if (customerFilter.trim()) {
        const q = customerFilter.trim().toLowerCase();
        if (
          !t.customerName.toLowerCase().includes(q) &&
          !t.customerPublicId.toLowerCase().includes(q) &&
          !t.customerId.toLowerCase().includes(q)
        )
          return false;
      }
      if (ownerFilter && t.ownerId !== ownerFilter) return false;
      if (bookingFilter.trim()) {
        const q = bookingFilter.trim().toLowerCase();
        if (
          !t.bookingReference.toLowerCase().includes(q) &&
          !t.bookingId.toLowerCase().includes(q) &&
          !t.razorpayPaymentId.toLowerCase().includes(q) &&
          !t.razorpayOrderId.toLowerCase().includes(q)
        )
          return false;
      }
      if (paymentStatusFilter && t.paymentStatus !== paymentStatusFilter) return false;
      if (transferStatusFilter && t.transferStatus !== transferStatusFilter) return false;
      if (settlementStatusFilter && t.settlementStatus !== settlementStatusFilter) return false;
      if (commissionFilter.trim()) {
        if (Number(t.commissionPercentage) !== Number(commissionFilter)) return false;
      }
      return true;
    });
  }, [
    initialTransactions,
    dateFrom,
    dateTo,
    customerFilter,
    ownerFilter,
    bookingFilter,
    paymentStatusFilter,
    transferStatusFilter,
    settlementStatusFilter,
    commissionFilter,
  ]);

  useEffect(() => {
    setTxPage(1);
  }, [dateFrom, dateTo, customerFilter, ownerFilter, bookingFilter, paymentStatusFilter, transferStatusFilter, settlementStatusFilter, commissionFilter]);

  const paginatedTransactions = useMemo(
    () => paginateItems(filteredTransactions, txPage, txPageSize),
    [filteredTransactions, txPage, txPageSize]
  );

  const paginatedLedger = useMemo(() => paginateItems(initialLedger, ledgerPage, 15), [initialLedger, ledgerPage]);
  const paginatedRefunds = useMemo(() => paginateItems(initialRefunds, refundsPage, 10), [initialRefunds, refundsPage]);

  // Live revenue impact preview for Global Commission
  const previewSample = useMemo(() => {
    const sampleBooking = 500;
    const plat = Math.round(sampleBooking * globalPct) / 100;
    const owner = Math.round((sampleBooking - plat) * 100) / 100;
    const deltaAnnualized =
      ((globalPct - commissionSettings.default_commission_percentage) / 100) *
      initialSummary.grossCollections;
    return { plat, owner, deltaAnnualized };
  }, [globalPct, commissionSettings.default_commission_percentage, initialSummary.grossCollections]);

  async function handleExportCsv() {
    setBusy('csv');
    setFeedback(null);
    const res = await exportAdminPaymentTransactionsCsvAction({
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      ownerId: ownerFilter || undefined,
      bookingId: bookingFilter || undefined,
      paymentStatus: paymentStatusFilter || undefined,
      transferStatus: transferStatusFilter || undefined,
      settlementStatus: settlementStatusFilter || undefined,
    });
    setBusy(null);
    if (res.error || !res.csv) {
      setFeedback({ type: 'error', text: res.error || 'CSV export failed.' });
      return;
    }
    const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = res.filename || 'parkxora-payments.csv';
    link.click();
    URL.revokeObjectURL(url);
    setFeedback({ type: 'success', text: `Exported ${res.rowCount} masked payment records cleanly.` });
  }

  async function handleUpdateGlobalCommission(e: React.FormEvent) {
    e.preventDefault();
    setBusy('global_comm');
    setFeedback(null);
    const res = await updateGlobalCommissionAction({
      newPercentage: globalPct,
      reason: globalReason,
      effectiveFrom: globalEffectiveFrom || undefined,
      confirmed: globalConfirmed,
    });
    setBusy(null);
    if (!('success' in res) || !res.success || res.error) {
      setFeedback({ type: 'error', text: res.error || 'Global commission update rejected.' });
    } else {
      setFeedback({
        type: 'success',
        text: `Global commission updated to ${globalPct.toFixed(2)}% for future bookings. Existing bookings preserved.`,
      });
      setGlobalReason('');
      setGlobalConfirmed(false);
      router.refresh();
    }
  }

  async function handleUpdateMaxPolicy(e: React.FormEvent) {
    e.preventDefault();
    setBusy('max_policy');
    setFeedback(null);
    const res = await updateMaxCommissionPolicyAction({
      maxPercentage: maxPct,
      reason: maxReason,
      confirmed: maxConfirmed,
    });
    setBusy(null);
    if (!('success' in res) || !res.success || res.error) {
      setFeedback({ type: 'error', text: res.error || 'Max commission policy update failed.' });
    } else {
      setFeedback({ type: 'success', text: `Business max commission cap updated to ${maxPct.toFixed(2)}%.` });
      setMaxReason('');
      setMaxConfirmed(false);
      router.refresh();
    }
  }

  async function handleSaveOwnerOverride(e: React.FormEvent) {
    e.preventDefault();
    if (!editingHost) return;
    setBusy(`ov:${editingHost.hostId}`);
    setFeedback(null);
    const res = await setOwnerCommissionOverrideAction({
      ownerId: editingHost.hostId,
      commissionPercentage: overridePct,
      reason: overrideReason,
      confirmed: overrideConfirmed,
    });
    setBusy(null);
    if (!('success' in res) || !res.success || res.error) {
      setFeedback({ type: 'error', text: res.error || 'Failed to update owner commission override.' });
    } else {
      setFeedback({
        type: 'success',
        text: ('requiresOwnerConsent' in res && res.requiresOwnerConsent)
          ? `Rate increase (${overridePct}%) saved as pending owner consent. Current rate stays active until owner accepts.`
          : `Owner override set to ${overridePct.toFixed(2)}% for ${editingHost.ownerName}.`,
      });
      setEditingHost(null);
      setOverrideReason('');
      setOverrideConfirmed(false);
      router.refresh();
    }
  }

  async function handleToggleOverride(host: HostCommissionRow) {
    setBusy(`toggle:${host.hostId}`);
    const res = await toggleOwnerCommissionOverrideAction({
      ownerId: host.hostId,
      isActive: !host.overrideActive,
      reason: `${host.overrideActive ? 'Deactivated' : 'Activated'} custom override from Admin Panel`,
    });
    setBusy(null);
    if (!('success' in res) || !res.success || res.error) {
      setFeedback({ type: 'error', text: res.error || 'Toggle failed.' });
    } else {
      setFeedback({
        type: 'success',
        text: `Owner override for ${host.ownerName} ${host.overrideActive ? 'deactivated' : 'activated'}.`,
      });
      router.refresh();
    }
  }

  async function handleSyncRoute(ownerId: string) {
    setBusy(`sync:${ownerId}`);
    const res = await syncOwnerRouteAccountAction({ ownerId });
    setBusy(null);
    if ('error' in res && res.error) setFeedback({ type: 'error', text: res.error });
    else if ('account' in res && res.account) {
      setFeedback({ type: 'success', text: `Synced Route Account: ${res.account.activation_status}` });
      router.refresh();
    }
  }

  return (
    <div className="space-y-6 max-w-7xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-5">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-mono text-purple-400 uppercase tracking-wider font-semibold">
              ParkXora Marketplace Finance
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase ${
                routeStatus.mode === 'live'
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
              }`}
            >
              {routeStatus.mode.toUpperCase()} • {routeStatus.routeEnabled ? 'ROUTE ENABLED' : 'ROUTE PENDING APPROVAL'}
            </span>
          </div>
          <h1 className="text-2xl font-black text-white mt-1">
            Payment Operations, Razorpay Route &amp; Commission Control
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Monitor gross collections, server-side splits, held Route transfers, settlements, refunds, and governance history.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/admin/payments/reconciliation"
            className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold flex items-center gap-1.5"
          >
            <Scale className="w-3.5 h-3.5 text-cyan-400" />
            <span>Reconciliation ({initialSummary.openDiscrepanciesCount})</span>
          </Link>

          <button
            type="button"
            disabled={busy === 'csv'}
            onClick={handleExportCsv}
            className="px-3.5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-lg shadow-purple-600/20 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{busy === 'csv' ? 'Exporting...' : 'Secure CSV Export'}</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl text-xs font-semibold flex items-center gap-2 border ${
            feedback.type === 'success'
              ? 'bg-emerald-950/60 border-emerald-800 text-emerald-300'
              : 'bg-rose-950/60 border-rose-800 text-rose-300'
          }`}
        >
          {feedback.type === 'success' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* 11-Metric Dashboard Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-semibold">
            <span>Total Collection</span>
            <IndianRupee className="w-3.5 h-3.5 text-cyan-400" />
          </div>
          <div className="text-lg font-black text-white mt-1 font-mono">
            ₹{initialSummary.grossCollections.toFixed(2)}
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-semibold">
            <span>ParkXora Commission</span>
            <TrendingUp className="w-3.5 h-3.5 text-purple-400" />
          </div>
          <div className="text-lg font-black text-purple-300 mt-1 font-mono">
            ₹{initialSummary.grossCommissionAndTaxEarned.toFixed(2)}
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="text-[11px] text-slate-400 font-semibold">Owner Earnings</div>
          <div className="text-lg font-black text-emerald-300 mt-1 font-mono">
            ₹{(initialSummary.providerEscrowPayable + initialSummary.providerPayoutsDisbursed).toFixed(2)}
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="text-[11px] text-slate-400 font-semibold">Gateway Charges</div>
          <div className="text-lg font-black text-slate-200 mt-1 font-mono">
            ₹{initialSummary.totalGatewayChargesInr.toFixed(2)}
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="text-[11px] text-slate-400 font-semibold">Route Fees</div>
          <div className="text-lg font-black text-slate-200 mt-1 font-mono">
            ₹{initialSummary.totalRouteChargesInr.toFixed(2)}
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="text-[11px] text-slate-400 font-semibold">Pending Settlements</div>
          <div className="text-lg font-black text-amber-300 mt-1 font-mono">
            ₹{initialSummary.pendingSettlementsInr.toFixed(2)}
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="text-[11px] text-slate-400 font-semibold">Completed Settlements</div>
          <div className="text-lg font-black text-emerald-400 mt-1 font-mono">
            ₹{initialSummary.completedSettlementsInr.toFixed(2)}
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="text-[11px] text-slate-400 font-semibold">Failed Transfers</div>
          <div className="text-lg font-black text-rose-400 mt-1 font-mono">
            ₹{initialSummary.failedTransfersInr.toFixed(2)}
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-semibold">
            <span>Refund Totals</span>
            <RotateCcw className="w-3.5 h-3.5 text-blue-400" />
          </div>
          <div className="text-lg font-black text-blue-300 mt-1 font-mono">
            ₹{initialSummary.totalRefundsDisbursed.toFixed(2)}
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="text-[11px] text-slate-400 font-semibold">Reversed Transfers</div>
          <div className="text-lg font-black text-fuchsia-300 mt-1 font-mono">
            ₹{initialSummary.reversedTransfersInr.toFixed(2)}
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 col-span-2 sm:col-span-1 lg:col-span-2">
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-semibold">
            <span>Open Discrepancies</span>
            <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
          </div>
          <div className="flex items-center justify-between mt-1">
            <span className="text-lg font-black text-amber-300 font-mono">
              {initialSummary.openDiscrepanciesCount}
            </span>
            <Link
              href="/admin/payments/reconciliation"
              className="text-[11px] text-cyan-400 font-bold hover:underline"
            >
              Inspect →
            </Link>
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-3">
        {[
          { id: 'transactions', label: `Transactions (${filteredTransactions.length})` },
          { id: 'commission', label: `Commission Management (${commissionSettings.default_commission_percentage}%)` },
          { id: 'route', label: `Linked Accounts (${initialHostRows.length})` },
          { id: 'ledger', label: `Refunds (${initialRefunds.length}) & Ledger (${initialLedger.length})` },
          { id: 'audit', label: `Financial Audit Logs (${auditLogs.length})` },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id as any)}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-colors ${
              activeTab === tab.id
                ? 'bg-purple-600 text-white shadow-md shadow-purple-600/20'
                : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-white'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* TAB 1: TRANSACTIONS + 8 FILTERS */}
      {activeTab === 'transactions' && (
        <div className="space-y-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              aria-label="Date From"
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-200"
            />
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              aria-label="Date To"
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-200"
            />
            <input
              type="text"
              value={customerFilter}
              onChange={(e) => setCustomerFilter(e.target.value)}
              placeholder="Filter Customer Name / ID..."
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-200"
            />
            <select
              value={ownerFilter}
              onChange={(e) => setOwnerFilter(e.target.value)}
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-200"
            >
              <option value="">All Owners</option>
              {initialHostRows.map((h) => (
                <option key={h.hostId} value={h.hostId}>
                  {h.ownerName} ({h.ownerPublicId})
                </option>
              ))}
            </select>
            <input
              type="text"
              value={bookingFilter}
              onChange={(e) => setBookingFilter(e.target.value)}
              placeholder="Booking Ref, ID, Order, Payment..."
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-200"
            />
            <select
              value={paymentStatusFilter}
              onChange={(e) => setPaymentStatusFilter(e.target.value)}
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-200"
            >
              <option value="">All Payment Statuses</option>
              <option value="pending">Pending</option>
              <option value="captured">Captured</option>
              <option value="partially_refunded">Partially Refunded</option>
              <option value="refunded">Refunded</option>
              <option value="failed">Failed</option>
            </select>
            <select
              value={transferStatusFilter}
              onChange={(e) => setTransferStatusFilter(e.target.value)}
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-200"
            >
              <option value="">All Transfer Statuses</option>
              <option value="not_initiated">Not Initiated</option>
              <option value="pending_route_approval">Pending Route Approval</option>
              <option value="pending_account">Pending Account</option>
              <option value="on_hold">On Hold</option>
              <option value="pending">Processing / Release Requested</option>
              <option value="processed">Processed</option>
              <option value="settled">Settled</option>
              <option value="failed">Failed</option>
              <option value="reversed">Reversed</option>
            </select>
            <div className="flex gap-2">
              <select
                value={settlementStatusFilter}
                onChange={(e) => setSettlementStatusFilter(e.target.value)}
                className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-200"
              >
                <option value="">All Settlements</option>
                <option value="not_settled">Not Settled</option>
                <option value="processing">Processing</option>
                <option value="settled">Settled</option>
                <option value="failed">Failed</option>
              </select>
              <input
                type="number"
                step="0.5"
                value={commissionFilter}
                onChange={(e) => setCommissionFilter(e.target.value)}
                placeholder="Comm %"
                className="w-24 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-200 font-mono"
              />
            </div>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400 uppercase text-[10px]">
                    <th className="py-3 px-3">Booking</th>
                    <th className="py-3 px-3">Customer</th>
                    <th className="py-3 px-3">Owner</th>
                    <th className="py-3 px-3">Space</th>
                    <th className="py-3 px-3">Order / Payment / Transfer ID</th>
                    <th className="py-3 px-3 text-right">Amount</th>
                    <th className="py-3 px-3 text-right">Comm %</th>
                    <th className="py-3 px-3 text-right">ParkXora</th>
                    <th className="py-3 px-3 text-right">Owner Share</th>
                    <th className="py-3 px-3 text-right">GW / Route Fee</th>
                    <th className="py-3 px-3">Payment / Transfer / Settlement</th>
                    <th className="py-3 px-3">Booking / Created</th>
                    <th className="py-3 px-3 text-right">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {paginatedTransactions.items.length === 0 ? (
                    <tr>
                      <td colSpan={13} className="py-10 text-center text-slate-500">
                        No transactions match current filters.
                      </td>
                    </tr>
                  ) : (
                    paginatedTransactions.items.map((t) => (
                      <tr key={t.bookingId} className="hover:bg-slate-800/30">
                        <td className="py-3 px-3 font-mono font-bold text-white">
                          <div>{t.bookingReference}</div>
                          <div className="text-[10px] text-slate-500">{t.bookingId.slice(0, 8)}</div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="text-slate-200 font-semibold">{t.customerName}</div>
                          <div className="text-[10px] font-mono text-slate-500">{t.customerPublicId}</div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="text-slate-200 font-semibold">{t.ownerName}</div>
                          <div className="text-[10px] font-mono text-slate-500">{t.ownerPublicId}</div>
                        </td>
                        <td className="py-3 px-3 text-slate-300 max-w-[140px] truncate">{t.spaceTitle}</td>
                        <td className="py-3 px-3 font-mono text-[10px] text-slate-400">
                          <div>Ord: {t.razorpayOrderId || '—'}</div>
                          <div>Pay: {t.razorpayPaymentId || '—'}</div>
                          <div>Trf: {t.razorpayTransferId || '—'}</div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-bold text-white">
                          ₹{t.grossAmountInr.toFixed(2)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-purple-300">
                          {t.commissionPercentage.toFixed(2)}%
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-purple-300">
                          ₹{t.platformCommissionInr.toFixed(2)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-emerald-300 font-bold">
                          ₹{t.ownerShareInr.toFixed(2)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-slate-400 text-[10px]">
                          <div>GW: ₹{t.gatewayChargesInr.toFixed(2)}</div>
                          <div>Rt: ₹{t.routeChargesInr.toFixed(2)}</div>
                        </td>
                        <td className="py-3 px-3 space-y-1">
                          <span className="inline-block px-2 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-cyan-300 mr-1">
                            P:{t.paymentStatus}
                          </span>
                          <span className="inline-block px-2 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-amber-300 mr-1">
                            T:{t.transferStatus}
                          </span>
                          <span className="inline-block px-2 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-emerald-300">
                            S:{t.settlementStatus}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-[10px] text-slate-400">
                          <div className="font-semibold text-slate-200 uppercase">{t.bookingStatus}</div>
                          <div>{new Date(t.createdAt).toLocaleString('en-IN')}</div>
                        </td>
                        <td className="py-3 px-3 text-right">
                          <Link
                            href={`/admin/payments/${t.bookingId}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[11px] font-bold"
                          >
                            <FileText className="w-3 h-3" />
                            <span>Inspect</span>
                          </Link>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <PaginationControls
              currentPage={paginatedTransactions.page}
              totalItems={paginatedTransactions.totalItems}
              pageSize={paginatedTransactions.pageSize}
              onPageChange={setTxPage}
              onPageSizeChange={setTxPageSize}
              pageSizeOptions={[15, 30, 50]}
              itemLabel="transactions"
              className="border-slate-800 bg-slate-900 text-slate-300 rounded-none border-x-0 border-b-0"
            />
          </div>
        </div>
      )}

      {/* TAB 2: COMMISSION GOVERNANCE */}
      {activeTab === 'commission' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Global Default Commission Card */}
            <form
              onSubmit={handleUpdateGlobalCommission}
              className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Percent className="w-4 h-4 text-purple-400" />
                  <h2 className="text-sm font-bold text-white">
                    Global Default Commission Rate
                  </h2>
                </div>
                {!isSuperAdmin && (
                  <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/30 text-[10px] font-bold flex items-center gap-1">
                    <Lock className="w-3 h-3" /> Super Admin Only
                  </span>
                )}
              </div>

              <p className="text-xs text-slate-400">
                Current Active: <strong className="text-white">{commissionSettings.default_commission_percentage.toFixed(2)}%</strong>{' '}
                • Max Policy Cap: <strong className="text-white">{commissionSettings.max_commission_percentage.toFixed(2)}%</strong>{' '}
                • Effective Since: {new Date(commissionSettings.effective_from).toLocaleString('en-IN')}
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block text-slate-300 font-semibold mb-1">New Commission (%)</label>
                  <input
                    type="number"
                    min={0}
                    max={commissionSettings.max_commission_percentage}
                    step={0.1}
                    disabled={!isSuperAdmin}
                    value={globalPct}
                    onChange={(e) => setGlobalPct(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 font-semibold mb-1">Effective From (Optional Future)</label>
                  <input
                    type="datetime-local"
                    disabled={!isSuperAdmin}
                    value={globalEffectiveFrom}
                    onChange={(e) => setGlobalEffectiveFrom(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs space-y-1">
                <div className="font-bold text-cyan-300">Before-Save Split &amp; Revenue Impact Preview</div>
                <div className="text-slate-300">
                  On ₹500 booking: ParkXora = <strong>₹{previewSample.plat.toFixed(2)}</strong> • Owner ={' '}
                  <strong>₹{previewSample.owner.toFixed(2)}</strong> • Customer = <strong>₹500.00 (₹0 fee)</strong>
                </div>
                <div className="text-slate-400">
                  Estimated platform delta on historical ₹{initialSummary.grossCollections.toFixed(0)} volume:{' '}
                  <strong className={previewSample.deltaAnnualized >= 0 ? 'text-emerald-400' : 'text-amber-300'}>
                    {previewSample.deltaAnnualized >= 0 ? '+' : ''}₹{previewSample.deltaAnnualized.toFixed(2)}
                  </strong>
                </div>
              </div>

              <input
                type="text"
                disabled={!isSuperAdmin}
                value={globalReason}
                onChange={(e) => setGlobalReason(e.target.value)}
                placeholder="Mandatory audit reason (min 5 chars)..."
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white"
              />

              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!isSuperAdmin}
                  checked={globalConfirmed}
                  onChange={(e) => setGlobalConfirmed(e.target.checked)}
                />
                <span>Confirm applying rate strictly to future eligible bookings (existing bookings stay untouched).</span>
              </label>

              <button
                type="submit"
                disabled={!isSuperAdmin || busy === 'global_comm' || !globalConfirmed}
                className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold disabled:opacity-40"
              >
                {busy === 'global_comm' ? 'Saving...' : 'Apply Global Commission Change'}
              </button>
            </form>

            {/* Business Maximum Cap Policy */}
            <form
              onSubmit={handleUpdateMaxPolicy}
              className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4"
            >
              <h2 className="text-sm font-bold text-white">Configurable Business Maximum Commission Policy</h2>
              <p className="text-xs text-slate-400">
                Server rejects any global or owner commission rate above this cap (0%–100%).
              </p>

              <div className="text-xs">
                <label className="block text-slate-300 font-semibold mb-1">Maximum Allowed Commission (%)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.5}
                  disabled={!isSuperAdmin}
                  value={maxPct}
                  onChange={(e) => setMaxPct(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                />
              </div>

              <input
                type="text"
                disabled={!isSuperAdmin}
                value={maxReason}
                onChange={(e) => setMaxReason(e.target.value)}
                placeholder="Governance reason for maximum cap change..."
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white"
              />

              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!isSuperAdmin}
                  checked={maxConfirmed}
                  onChange={(e) => setMaxConfirmed(e.target.checked)}
                />
                <span>Confirm updating platform maximum commission guardrail.</span>
              </label>

              <button
                type="submit"
                disabled={!isSuperAdmin || busy === 'max_policy' || !maxConfirmed}
                className="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-white text-xs font-bold disabled:opacity-40"
              >
                Save Maximum Cap Policy
              </button>
            </form>
          </div>

          {/* Owner-Wise Overrides Table */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="p-4 border-b border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">Owner-Specific Commission Overrides</h3>
              <span className="text-[11px] text-slate-400">
                Priority: Approved Active Owner Override &gt; Global Default ({commissionSettings.default_commission_percentage}%)
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400 uppercase text-[10px]">
                    <th className="py-3 px-4">Owner</th>
                    <th className="py-3 px-4 text-right">Current Rate</th>
                    <th className="py-3 px-4">Override Status</th>
                    <th className="py-3 px-4">Consent Status</th>
                    <th className="py-3 px-4 text-right">Volume / Commission</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {initialHostRows.map((h) => (
                    <tr key={h.hostId} className="hover:bg-slate-800/30">
                      <td className="py-3 px-4">
                        <div className="font-bold text-white">{h.ownerName}</div>
                        <div className="text-[10px] font-mono text-slate-500">{h.ownerPublicId}</div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-purple-300">
                        {(h.commissionRate * 100).toFixed(2)}%
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            h.overrideActive
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {h.isCustomRate ? (h.overrideActive ? 'Active Override' : 'Inactive Override') : 'Global Default'}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-300">
                        {h.consentStatus.replace(/_/g, ' ')}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-slate-300">
                        ₹{h.grossBookingVolume.toFixed(0)} / ₹{h.adminCommissionGenerated.toFixed(0)}
                      </td>
                      <td className="py-3 px-4 text-right space-x-2">
                        {canManageOwnerCommission && (
                          <>
                            {h.isCustomRate && (
                              <button
                                type="button"
                                disabled={busy === `toggle:${h.hostId}`}
                                onClick={() => handleToggleOverride(h)}
                                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold"
                              >
                                {h.overrideActive ? 'Deactivate' : 'Activate'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setEditingHost(h);
                                setOverridePct(Math.round(h.commissionRate * 10000) / 100);
                              }}
                              className="px-2.5 py-1 rounded bg-purple-600/20 hover:bg-purple-600/40 text-purple-200 border border-purple-500/30 text-[11px] font-bold"
                            >
                              Set Override
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Immutable Commission History */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="p-4 border-b border-slate-800">
              <h3 className="text-sm font-bold text-white">Immutable Commission Audit History ({commissionHistory.length})</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400 uppercase text-[10px]">
                    <th className="py-3 px-4">Timestamp</th>
                    <th className="py-3 px-4">Scope / Owner</th>
                    <th className="py-3 px-4">Old → New</th>
                    <th className="py-3 px-4">Effective From</th>
                    <th className="py-3 px-4">Admin</th>
                    <th className="py-3 px-4">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {commissionHistory.map((h) => (
                    <tr key={h.id}>
                      <td className="py-2.5 px-4 text-slate-400">{new Date(h.created_at).toLocaleString('en-IN')}</td>
                      <td className="py-2.5 px-4 font-mono text-cyan-300">
                        {h.scope} {h.owner_id ? `(${h.owner_id.slice(0, 8)})` : ''}
                      </td>
                      <td className="py-2.5 px-4 font-mono font-bold text-white">
                        {h.old_percentage}% → {h.new_percentage}%
                      </td>
                      <td className="py-2.5 px-4 text-slate-300">{new Date(h.effective_from).toLocaleString('en-IN')}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-400">{(h.changed_by || 'system').slice(0, 8)}</td>
                      <td className="py-2.5 px-4 text-slate-300">{h.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: ROUTE LINKED ACCOUNTS */}
      {activeTab === 'route' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-bold text-white">Owner Razorpay Route Linked Accounts</h2>
            <span className="text-xs text-slate-400">
              Transfers require ACTIVE Linked Account &amp; RAZORPAY_ROUTE_ENABLED=true
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400 uppercase text-[10px]">
                  <th className="py-3 px-4">Owner</th>
                  <th className="py-3 px-4">Linked Account ID</th>
                  <th className="py-3 px-4">Onboarding Status</th>
                  <th className="py-3 px-4">Activation Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {initialHostRows.map((h) => (
                  <tr key={h.hostId}>
                    <td className="py-3 px-4">
                      <div className="font-bold text-white">{h.ownerName}</div>
                      <div className="text-[10px] font-mono text-slate-500">{h.ownerPublicId}</div>
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-300">{h.routeAccountId || 'Not provisioned'}</td>
                    <td className="py-3 px-4 font-mono text-slate-300">{h.routeOnboardingStatus}</td>
                    <td className="py-3 px-4">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          h.routeActivationStatus === 'ACTIVE'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {h.routeActivationStatus}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right space-x-2">
                      <button
                        type="button"
                        disabled={busy === `sync:${h.hostId}`}
                        onClick={() => handleSyncRoute(h.hostId)}
                        className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[11px] font-bold inline-flex items-center gap-1"
                      >
                        <RefreshCw className={`w-3 h-3 ${busy === `sync:${h.hostId}` ? 'animate-spin' : ''}`} />
                        <span>Sync Status</span>
                      </button>
                      <Link
                        href={`/admin/hosts/${h.hostId}`}
                        className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-bold inline-flex items-center gap-1"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>Host File</span>
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: REFUNDS & LEDGER */}
      {activeTab === 'ledger' && (
        <div className="space-y-6">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="p-4 border-b border-slate-800">
              <h3 className="text-sm font-bold text-white">Refund Records ({initialRefunds.length})</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400 uppercase text-[10px]">
                    <th className="py-3 px-4">Customer</th>
                    <th className="py-3 px-4">Booking</th>
                    <th className="py-3 px-4">Refund Type</th>
                    <th className="py-3 px-4 text-right">Amount</th>
                    <th className="py-3 px-4">Gateway Ref</th>
                    <th className="py-3 px-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {paginatedRefunds.items.map((r) => (
                    <tr key={r.id}>
                      <td className="py-3 px-4 text-white font-semibold">{r.customerFullName}</td>
                      <td className="py-3 px-4 font-mono text-cyan-300">{r.booking_id.slice(0, 8)}</td>
                      <td className="py-3 px-4 text-slate-300">{r.refund_type}</td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-blue-300">
                        ₹{Number(r.approved_amount ?? r.requested_amount).toFixed(2)}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-400">{r.provider_refund_id || 'Pending'}</td>
                      <td className="py-3 px-4 font-mono uppercase text-[10px] text-emerald-300">{r.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <PaginationControls
              currentPage={paginatedRefunds.page}
              totalItems={paginatedRefunds.totalItems}
              pageSize={paginatedRefunds.pageSize}
              onPageChange={setRefundsPage}
              onPageSizeChange={() => {}}
              pageSizeOptions={[10]}
              itemLabel="refunds"
              className="border-slate-800 bg-slate-900 text-slate-300 rounded-none border-x-0 border-b-0"
            />
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="p-4 border-b border-slate-800">
              <h3 className="text-sm font-bold text-white">Double-Entry Financial Ledger ({initialLedger.length})</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400 uppercase text-[10px]">
                    <th className="py-3 px-4">Timestamp</th>
                    <th className="py-3 px-4">Entry Type</th>
                    <th className="py-3 px-4">Debit → Credit</th>
                    <th className="py-3 px-4 text-right">Amount</th>
                    <th className="py-3 px-4">Description</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {paginatedLedger.items.map((l) => (
                    <tr key={l.id}>
                      <td className="py-2.5 px-4 text-slate-400">{new Date(l.created_at).toLocaleString('en-IN')}</td>
                      <td className="py-2.5 px-4 font-mono text-cyan-300">{l.entry_type}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-300">
                        {l.debit_account} → {l.credit_account}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono font-bold text-white">₹{l.amount.toFixed(2)}</td>
                      <td className="py-2.5 px-4 text-slate-300">{l.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <PaginationControls
              currentPage={paginatedLedger.page}
              totalItems={paginatedLedger.totalItems}
              pageSize={paginatedLedger.pageSize}
              onPageChange={setLedgerPage}
              onPageSizeChange={() => {}}
              pageSizeOptions={[15]}
              itemLabel="entries"
              className="border-slate-800 bg-slate-900 text-slate-300 rounded-none border-x-0 border-b-0"
            />
          </div>
        </div>
      )}

      {/* TAB 5: FINANCIAL AUDIT LOGS */}
      {activeTab === 'audit' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-slate-800">
            <h3 className="text-sm font-bold text-white">Immutable Financial Audit Trail ({auditLogs.length})</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400 uppercase text-[10px]">
                  <th className="py-3 px-4">Timestamp</th>
                  <th className="py-3 px-4">Action</th>
                  <th className="py-3 px-4">Entity</th>
                  <th className="py-3 px-4">Actor</th>
                  <th className="py-3 px-4">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {auditLogs.map((a) => (
                  <tr key={a.id}>
                    <td className="py-2.5 px-4 text-slate-400">{new Date(a.created_at).toLocaleString('en-IN')}</td>
                    <td className="py-2.5 px-4 font-mono font-bold text-purple-300">{a.action}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-300">
                      {a.entity_type}:{a.entity_id.slice(0, 12)}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-400">{a.actor_id ? a.actor_id.slice(0, 8) : 'system'}</td>
                    <td className="py-2.5 px-4 text-slate-300">{a.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Owner Override Modal */}
      {editingHost && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveOwnerOverride}
            className="bg-slate-900 border border-slate-700 rounded-2xl p-6 max-w-md w-full space-y-4 shadow-2xl"
          >
            <h3 className="text-base font-bold text-white">
              Set Owner Commission Override — {editingHost.ownerName}
            </h3>
            <p className="text-xs text-slate-400">
              Current Effective Rate: {(editingHost.commissionRate * 100).toFixed(2)}%. Increases require owner acceptance before activation.
            </p>
            <div className="text-xs space-y-3">
              <div>
                <label className="block text-slate-300 font-semibold mb-1">Override Commission (%)</label>
                <input
                  type="number"
                  min={0}
                  max={commissionSettings.max_commission_percentage}
                  step={0.1}
                  value={overridePct}
                  onChange={(e) => setOverridePct(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                />
              </div>
              <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-300">
                Preview on ₹500 booking: ParkXora <strong>₹{((500 * overridePct) / 100).toFixed(2)}</strong> • Owner{' '}
                <strong>₹{(500 - (500 * overridePct) / 100).toFixed(2)}</strong>
              </div>
              <input
                type="text"
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="Reason (min 5 characters)..."
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              />
              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={overrideConfirmed}
                  onChange={(e) => setOverrideConfirmed(e.target.checked)}
                />
                <span>Confirm owner-specific rate change.</span>
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingHost(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs font-bold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!overrideConfirmed || busy === `ov:${editingHost.hostId}`}
                className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold disabled:opacity-40"
              >
                Save Override
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
