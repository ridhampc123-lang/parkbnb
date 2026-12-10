'use client';

import { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PaginationControls, paginateItems } from '@/components/ui/pagination-controls';
import {
  IndianRupee,
  TrendingUp,
  RotateCcw,
  Landmark,
  Percent,
  CheckCircle2,
  AlertCircle,
  Search,
  Send,
  X,
  Building2,
} from 'lucide-react';
import {
  AdminCommissionSummary,
  FinancialLedgerEntry,
  RefundEntity,
} from '@/types/database';
import {
  disburseAdminCommissionAction,
  overrideHostCommissionAction,
  updatePlatformSettingsAction,
} from '@/server/actions/admin-actions';

interface EnrichedRefund extends RefundEntity {
  customerIdResolved?: string;
  customerFullName?: string;
  customerEmail?: string | null;
  customerPhone?: string | null;
  customerPublicId?: string;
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
  grossBookingVolume: number;
  adminCommissionGenerated: number;
  hostEarnings: number;
  unpaidBalance: number;
}

export function PaymentsClient({
  initialSummary,
  initialLedger,
  initialRefunds,
  initialHostRows,
}: {
  initialSummary: AdminCommissionSummary;
  initialLedger: FinancialLedgerEntry[];
  initialRefunds: EnrichedRefund[];
  initialHostRows: HostCommissionRow[];
}) {
  const router = useRouter();
  const [summary, setSummary] = useState<AdminCommissionSummary>(initialSummary);
  const [ledger, setLedger] = useState<FinancialLedgerEntry[]>(initialLedger);
  const [hostRows, setHostRows] = useState<HostCommissionRow[]>(initialHostRows);

  const [defaultRatePct, setDefaultRatePct] = useState<number>(
    Math.round(summary.defaultCommissionRate * 1000) / 10
  );
  const [gstPct, setGstPct] = useState<number>(Math.round(summary.gstRate * 1000) / 10);

  // Admin Commission Settlement Modal
  const [settleOpen, setSettleOpen] = useState(false);
  const [settleAmount, setSettleAmount] = useState<number>(summary.adminAccountBalance);
  const [settleMethod, setSettleMethod] = useState<'NEFT' | 'IMPS' | 'UPI' | 'TREASURY'>('NEFT');
  const [destAccount, setDestAccount] = useState('ParkBnB Operations Treasury • HDFC-XXXX');
  const [settleNotes, setSettleNotes] = useState('');

  // Per-host quick commission edit
  const [editingHostId, setEditingHostId] = useState<string | null>(null);
  const [hostRatePct, setHostRatePct] = useState<number>(15);

  const [ledgerFilter, setLedgerFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [hostsPage, setHostsPage] = useState(1);
  const [refundsPage, setRefundsPage] = useState(1);
  const [ledgerPage, setLedgerPage] = useState(1);
  const [ledgerPageSize, setLedgerPageSize] = useState(15);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const filteredLedger = useMemo(
    () =>
      ledger.filter((e) => {
        if (ledgerFilter !== 'all' && e.entry_type !== ledgerFilter) return false;
        if (search.trim()) {
          const q = search.trim().toLowerCase();
          return (
            e.description.toLowerCase().includes(q) ||
            e.debit_account.toLowerCase().includes(q) ||
            e.credit_account.toLowerCase().includes(q) ||
            (e.reference_id || '').toLowerCase().includes(q)
          );
        }
        return true;
      }),
    [ledger, ledgerFilter, search]
  );

  useEffect(() => {
    setLedgerPage(1);
  }, [ledgerFilter, search]);

  const paginatedHosts = useMemo(() => paginateItems(hostRows, hostsPage, 10), [hostRows, hostsPage]);
  const paginatedRefunds = useMemo(() => paginateItems(initialRefunds, refundsPage, 10), [initialRefunds, refundsPage]);
  const paginatedLedger = useMemo(
    () => paginateItems(filteredLedger, ledgerPage, ledgerPageSize),
    [filteredLedger, ledgerPage, ledgerPageSize]
  );

  async function handleSaveGlobalCommission(e: React.FormEvent) {
    e.preventDefault();
    setBusy('global_comm');
    setFeedback(null);
    const res = await updatePlatformSettingsAction({
      platformCommissionRate: defaultRatePct / 100,
      gstRate: gstPct / 100,
    });
    setBusy(null);
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else {
      setSummary((s) => ({
        ...s,
        defaultCommissionRate: defaultRatePct / 100,
        gstRate: gstPct / 100,
      }));
      setFeedback({
        type: 'success',
        text: `Admin decided default commission updated to ${defaultRatePct}% (+${gstPct}% GST). New bookings credit this rate to the Admin account.`,
      });
      router.refresh();
    }
  }

  async function handleSettleAdminCommission(e: React.FormEvent) {
    e.preventDefault();
    setBusy('settle');
    setFeedback(null);
    const res = await disburseAdminCommissionAction({
      amount: settleAmount,
      paymentMethod: settleMethod,
      destinationAccount: destAccount,
      notes: settleNotes,
    });
    setBusy(null);
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else {
      if (res.entry) {
        setLedger((prev) => [res.entry!, ...prev]);
      }
      setSummary((s) => {
        const nextSettled = Math.round((s.adminAccountSettled + Number(res.amount || 0)) * 100) / 100;
        const nextAvail = Math.round(Math.max(0, s.adminAccountBalance - Number(res.amount || 0)) * 100) / 100;
        setSettleAmount(nextAvail);
        return {
          ...s,
          adminAccountSettled: nextSettled,
          adminAccountBalance: nextAvail,
        };
      });
      setSettleOpen(false);
      setSettleNotes('');
      setFeedback({
        type: 'success',
        text: `₹${Number(res.amount || 0).toFixed(2)} transferred to Admin settlement account (${res.reference}).`,
      });
      router.refresh();
    }
  }

  async function handleSaveHostRate(hostId: string) {
    setBusy(`host:${hostId}`);
    setFeedback(null);
    const res = await overrideHostCommissionAction({
      hostId,
      customRate: hostRatePct / 100,
    });
    setBusy(null);
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else {
      setHostRows((prev) =>
        prev.map((r) =>
          r.hostId === hostId
            ? { ...r, commissionRate: hostRatePct / 100, isCustomRate: true }
            : r
        )
      );
      setEditingHostId(null);
      setFeedback({ type: 'success', text: `Owner commission rate updated to ${hostRatePct}%.` });
      router.refresh();
    }
  }

  return (
    <div className="space-y-8 max-w-7xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <span className="text-[11px] font-mono text-purple-400 uppercase tracking-wider font-semibold">
            Admin Treasury &amp; Financial Governance
          </span>
          <h1 className="text-2xl font-black text-white mt-1">
            Admin Income, Commission Engine &amp; Escrow Ledger
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Real-time double-entry accounting: configure Admin commission %, inspect incoming fees credited to Admin Account, and settle treasury funds.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setSettleAmount(summary.adminAccountBalance);
            setSettleOpen(true);
          }}
          disabled={summary.adminAccountBalance <= 0}
          className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-2 shadow-lg disabled:opacity-40 self-start"
        >
          <Landmark className="w-4 h-4" />
          <span>Withdraw / Settle Admin Commission (₹{summary.adminAccountBalance.toFixed(2)})</span>
        </button>
      </div>

      {feedback && (
        <div
          className={`p-4 rounded-xl text-xs font-semibold flex items-center gap-2 border ${
            feedback.type === 'success'
              ? 'bg-emerald-950/60 border-emerald-800 text-emerald-300'
              : 'bg-rose-950/60 border-rose-800 text-rose-300'
          }`}
        >
          {feedback.type === 'success' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Admin Income & Escrow KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-slate-900 border border-slate-800 p-5 rounded-card space-y-1">
          <span className="text-xs text-slate-400 font-medium">Gross Customer Inflows</span>
          <div className="text-2xl font-black text-white font-mono">₹{summary.grossCollections.toFixed(2)}</div>
          <span className="text-[11px] text-slate-500">Total bookings + extensions collected</span>
        </div>

        <div className="bg-slate-900 border border-purple-500/30 p-5 rounded-card space-y-1">
          <span className="text-xs text-purple-300 font-semibold">Net Admin Commission Earned</span>
          <div className="text-2xl font-black text-emerald-400 font-mono">₹{summary.netCommissionEarned.toFixed(2)}</div>
          <span className="text-[11px] text-slate-400">
            Base Fee ₹{summary.commissionFeeOnly.toFixed(2)} + GST ₹{summary.taxCollectedOnly.toFixed(2)}
            {summary.commissionReversed > 0 ? ` (-₹${summary.commissionReversed.toFixed(2)} rev)` : ''}
          </span>
        </div>

        <div className="bg-slate-900 border border-emerald-500/30 p-5 rounded-card space-y-1">
          <span className="text-xs text-emerald-300 font-semibold">Admin Account Available</span>
          <div className="text-2xl font-black text-cyan-300 font-mono">₹{summary.adminAccountBalance.toFixed(2)}</div>
          <span className="text-[11px] text-slate-400">
            Settled to Admin Bank: ₹{summary.adminAccountSettled.toFixed(2)}
          </span>
        </div>

        <div className="bg-slate-900 border border-slate-800 p-5 rounded-card space-y-1">
          <span className="text-xs text-slate-400 font-medium">Host Escrow / Refunds</span>
          <div className="text-2xl font-black text-amber-300 font-mono">₹{summary.pendingHostPayouts.toFixed(2)}</div>
          <span className="text-[11px] text-slate-500">
            Pending to Hosts • Refunds: ₹{summary.totalRefundsDisbursed.toFixed(2)}
          </span>
        </div>
      </div>

      {/* Admin Decided Commission Policy Control */}
      <form
        onSubmit={handleSaveGlobalCommission}
        className="bg-slate-900 border border-slate-800 rounded-card p-5 flex flex-col md:flex-row md:items-end justify-between gap-4 text-xs"
      >
        <div className="space-y-1">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Percent className="w-4 h-4 text-purple-400" />
            <span>Admin Decided Marketplace Commission Rule</span>
          </h2>
          <p className="text-slate-400">
            Every booking and parking extension routes this commission (+ GST) into the Admin Account (`PLATFORM_REVENUE`). Owners with custom rates override this percentage.
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-3 shrink-0">
          <div>
            <label className="block text-[10px] text-slate-400 font-semibold mb-1">Default Commission (%)</label>
            <input
              type="number"
              step={0.5}
              min={0}
              max={50}
              value={defaultRatePct}
              onChange={(e) => setDefaultRatePct(Number(e.target.value))}
              className="w-28 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
            />
          </div>
          <div>
            <label className="block text-[10px] text-slate-400 font-semibold mb-1">GST on Commission (%)</label>
            <input
              type="number"
              step={0.5}
              min={0}
              max={30}
              value={gstPct}
              onChange={(e) => setGstPct(Number(e.target.value))}
              className="w-28 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
            />
          </div>
          <button
            type="submit"
            disabled={busy === 'global_comm'}
            className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-bold"
          >
            {busy === 'global_comm' ? 'Saving...' : 'Apply Commission Rule'}
          </button>
        </div>
      </form>

      {/* Per-Host Commission & Revenue Table */}
      <div className="bg-slate-900 rounded-card border border-slate-800 overflow-hidden shadow-sm">
        <div className="p-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Building2 className="w-4 h-4 text-emerald-400" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
              Admin Commission &amp; Payout Breakdown by Owner ({hostRows.length})
            </h3>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-950 border-b border-slate-800 text-slate-400 font-semibold uppercase text-[10px]">
              <tr>
                <th className="p-3.5">Owner (Full Unmasked Details)</th>
                <th className="p-3.5 text-center">Commission %</th>
                <th className="p-3.5 text-right">Gross Volume</th>
                <th className="p-3.5 text-right">Admin Commission</th>
                <th className="p-3.5 text-right">Host Unpaid Escrow</th>
                <th className="p-3.5 text-right">Manage</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {paginatedHosts.items.map((row) => (
                <tr key={row.hostId} className="hover:bg-slate-800/30">
                  <td className="p-3.5">
                    <Link href={`/admin/hosts/${row.hostId}`} className="font-bold text-white hover:text-emerald-300">
                      {row.ownerName}
                    </Link>
                    <div className="font-mono text-[10px] text-slate-400">
                      {row.ownerPublicId} • {row.contactName} • {[row.email, row.phone].filter(Boolean).join(' • ')}
                    </div>
                  </td>
                  <td className="p-3.5 text-center font-mono">
                    {editingHostId === row.hostId ? (
                      <div className="inline-flex items-center gap-1">
                        <input
                          type="number"
                          step={0.5}
                          min={0}
                          max={50}
                          value={hostRatePct}
                          onChange={(e) => setHostRatePct(Number(e.target.value))}
                          className="w-16 px-2 py-1 rounded bg-slate-950 border border-slate-700 text-white"
                        />
                        <button
                          type="button"
                          onClick={() => handleSaveHostRate(row.hostId)}
                          className="px-2 py-1 rounded bg-purple-600 text-white text-[10px] font-bold"
                        >
                          Save
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingHostId(row.hostId);
                          setHostRatePct(Math.round(row.commissionRate * 1000) / 10);
                        }}
                        className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-purple-300 font-bold"
                      >
                        {(row.commissionRate * 100).toFixed(1)}% {row.isCustomRate ? '(Custom)' : '(Default)'}
                      </button>
                    )}
                  </td>
                  <td className="p-3.5 text-right font-mono text-white">₹{row.grossBookingVolume.toFixed(2)}</td>
                  <td className="p-3.5 text-right font-mono font-bold text-emerald-400">₹{row.adminCommissionGenerated.toFixed(2)}</td>
                  <td className="p-3.5 text-right font-mono text-amber-300">₹{row.unpaidBalance.toFixed(2)}</td>
                  <td className="p-3.5 text-right">
                    <Link
                      href={`/admin/hosts/${row.hostId}`}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 font-semibold"
                    >
                      Open / Disburse →
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <PaginationControls
          currentPage={paginatedHosts.page}
          totalItems={paginatedHosts.totalItems}
          pageSize={paginatedHosts.pageSize}
          onPageChange={setHostsPage}
          itemLabel="hosts"
          tone="dark"
          className="rounded-none border-x-0 border-b-0"
        />
      </div>

      {/* Customer Refund Requests Queue (Full Unmasked Identities) */}
      <div className="bg-slate-900 rounded-card border border-slate-800 overflow-hidden shadow-sm">
        <div className="p-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <RotateCcw className="w-4 h-4 text-rose-400" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
              Customer Refund Requests &amp; Disputes ({initialRefunds.length})
            </h3>
          </div>
          <Link href="/admin/cancellations" className="text-[11px] text-cyan-400 hover:underline">
            Manage in Cancellation Console →
          </Link>
        </div>

        {initialRefunds.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">No pending or processed customer refund requests.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-950 border-b border-slate-800 text-slate-400 font-semibold uppercase text-[10px]">
                <tr>
                  <th className="p-3.5">Date</th>
                  <th className="p-3.5">Booking Ref</th>
                  <th className="p-3.5">Customer (Full Unmasked)</th>
                  <th className="p-3.5">Reason</th>
                  <th className="p-3.5">Status</th>
                  <th className="p-3.5 text-right">Amount (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {paginatedRefunds.items.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-800/40 transition-colors">
                    <td className="p-3.5 text-slate-400 font-mono text-[11px]">
                      {new Date(r.created_at).toLocaleDateString()} {new Date(r.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td className="p-3.5 font-mono font-bold text-slate-200">
                      {r.booking?.booking_reference || r.booking_id.slice(0, 8)}
                    </td>
                    <td className="p-3.5">
                      {r.customerIdResolved ? (
                        <Link href={`/admin/users/${r.customerIdResolved}`} className="font-semibold text-white hover:text-cyan-300">
                          {r.customerFullName}
                        </Link>
                      ) : (
                        <span className="font-semibold text-white">{r.customerFullName}</span>
                      )}
                      <div className="font-mono text-[10px] text-slate-400">
                        {[r.customerPublicId, r.customerEmail, r.customerPhone].filter(Boolean).join(' • ')}
                      </div>
                    </td>
                    <td className="p-3.5 text-slate-300 max-w-xs truncate">{r.reason}</td>
                    <td className="p-3.5">
                      <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-slate-800 text-slate-200">
                        {r.status}
                      </span>
                    </td>
                    <td className="p-3.5 text-right font-mono font-bold text-white">
                      ₹{Number(r.approved_amount ?? r.requested_amount ?? 0).toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <PaginationControls
          currentPage={paginatedRefunds.page}
          totalItems={paginatedRefunds.totalItems}
          pageSize={paginatedRefunds.pageSize}
          onPageChange={setRefundsPage}
          itemLabel="refunds"
          tone="dark"
          className="rounded-none border-x-0 border-b-0"
        />
      </div>

      {/* Double-Entry Ledger Table */}
      <div className="bg-slate-900 rounded-card border border-slate-800 overflow-hidden shadow-sm">
        <div className="p-4 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            Immutable Double-Entry Ledger ({filteredLedger.length} / {ledger.length})
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-2 text-slate-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search ledger..."
                className="pl-8 pr-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-white"
              />
            </div>
            <select
              value={ledgerFilter}
              onChange={(e) => setLedgerFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-300"
            >
              <option value="all">All Types</option>
              <option value="CUSTOMER_PAYMENT">CUSTOMER_PAYMENT</option>
              <option value="PLATFORM_COMMISSION">PLATFORM_COMMISSION</option>
              <option value="PROVIDER_PAYABLE">PROVIDER_PAYABLE</option>
              <option value="PROVIDER_PAYOUT">PROVIDER_PAYOUT</option>
              <option value="REFUND_CUSTOMER">REFUND_CUSTOMER</option>
              <option value="COMMISSION_REVERSAL">COMMISSION_REVERSAL</option>
              <option value="ADJUSTMENT">ADJUSTMENT (Admin Settlements)</option>
            </select>
          </div>
        </div>

        {filteredLedger.length === 0 ? (
          <div className="p-12 text-center text-xs text-slate-400">
            No matching transactions posted to the financial ledger yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-950 border-b border-slate-800 text-slate-400 font-semibold uppercase text-[10px]">
                <tr>
                  <th className="p-3.5">Timestamp</th>
                  <th className="p-3.5">Type</th>
                  <th className="p-3.5">Debit Account</th>
                  <th className="p-3.5">Credit Account</th>
                  <th className="p-3.5">Description</th>
                  <th className="p-3.5">Reference ID</th>
                  <th className="p-3.5 text-right">Amount (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {paginatedLedger.items.map((e) => (
                  <tr key={e.id} className="hover:bg-slate-800/40 transition-colors">
                    <td className="p-3.5 text-slate-400 font-mono text-[11px]">
                      {new Date(e.created_at).toLocaleString('en-IN')}
                    </td>
                    <td className="p-3.5">
                      <span
                        className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                          e.entry_type === 'PLATFORM_COMMISSION'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : e.entry_type === 'CUSTOMER_PAYMENT'
                              ? 'bg-blue-500/20 text-blue-300'
                              : e.entry_type === 'ADJUSTMENT'
                                ? 'bg-purple-500/20 text-purple-300'
                                : e.entry_type === 'REFUND_CUSTOMER'
                                  ? 'bg-rose-500/20 text-rose-300'
                                  : 'bg-slate-800 text-slate-300'
                        }`}
                      >
                        {e.entry_type}
                      </span>
                    </td>
                    <td className="p-3.5 font-mono text-slate-300 text-[11px]">{e.debit_account}</td>
                    <td className="p-3.5 font-mono text-slate-300 text-[11px]">{e.credit_account}</td>
                    <td className="p-3.5 text-slate-200 max-w-sm">{e.description}</td>
                    <td className="p-3.5 font-mono text-slate-400 text-[11px]">{e.reference_id || '—'}</td>
                    <td className="p-3.5 text-right font-mono font-bold text-white">
                      ₹{Number(e.amount).toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <PaginationControls
          currentPage={paginatedLedger.page}
          totalItems={paginatedLedger.totalItems}
          pageSize={paginatedLedger.pageSize}
          onPageChange={setLedgerPage}
          onPageSizeChange={setLedgerPageSize}
          itemLabel="ledger entries"
          tone="dark"
          className="rounded-none border-x-0 border-b-0"
        />
      </div>

      {/* Admin Commission Settlement Modal */}
      {settleOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSettleAdminCommission}
            className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 space-y-4 text-xs shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Landmark className="w-4 h-4 text-emerald-400" />
                <span>Settle Commission to Admin Account</span>
              </h3>
              <button type="button" onClick={() => setSettleOpen(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex justify-between">
              <span className="text-slate-400">Available Admin Account Balance:</span>
              <span className="font-mono font-bold text-emerald-400">₹{summary.adminAccountBalance.toFixed(2)}</span>
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">Transfer Amount (₹)</label>
              <input
                type="number"
                step="0.01"
                max={summary.adminAccountBalance}
                value={settleAmount}
                onChange={(e) => setSettleAmount(Number(e.target.value))}
                required
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">Settlement Rail</label>
              <select
                value={settleMethod}
                onChange={(e) => setSettleMethod(e.target.value as any)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              >
                <option value="NEFT">NEFT Bank Transfer</option>
                <option value="IMPS">IMPS Instant Transfer</option>
                <option value="UPI">Corporate UPI Settlement</option>
                <option value="TREASURY">Treasury Reconciliation</option>
              </select>
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">Admin Bank Account / UPI Destination</label>
              <input
                type="text"
                value={destAccount}
                onChange={(e) => setDestAccount(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">Audit Notes (Optional)</label>
              <input
                type="text"
                value={settleNotes}
                onChange={(e) => setSettleNotes(e.target.value)}
                placeholder="e.g. Monthly platform commission sweep"
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setSettleOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-slate-800 text-slate-300 font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy === 'settle' || settleAmount <= 0}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{busy === 'settle' ? 'Settling...' : 'Confirm Admin Transfer'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
