'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Booking,
  FinancialLedgerEntry,
  OwnerRouteAccount,
  OwnerTransferRecord,
  PaymentLedgerRecord,
  ReconciliationDiscrepancyRecord,
  RefundEntity,
  TransferReversalRecord,
  WebhookEventInboxRecord,
} from '@/types/database';
import {
  releaseTransferHoldAdminAction,
  retryRouteTransferForBookingAction,
} from '@/server/actions/payment-route-actions';
import {
  ArrowLeft,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Unlock,
  Clock,
  ShieldCheck,
} from 'lucide-react';

export function TransactionDetailClient({
  booking,
  spaceTitle,
  customerLabel,
  ownerLabel,
  split,
  paymentLedgers,
  transfers,
  reversals,
  routeAccount,
  refunds,
  ledgerEntries,
  webhooks,
  discrepancies,
  canManageRoute,
  canReleaseHold,
}: {
  booking: Booking;
  spaceTitle: string;
  customerLabel: string;
  ownerLabel: string;
  split: {
    grossAmountPaise: number;
    grossAmountInr: number;
    commissionPercentage: number;
    platformCommissionPaise: number;
    platformCommissionInr: number;
    ownerSharePaise: number;
    ownerShareInr: number;
  };
  paymentLedgers: PaymentLedgerRecord[];
  transfers: OwnerTransferRecord[];
  reversals: TransferReversalRecord[];
  routeAccount: OwnerRouteAccount | null;
  refunds: RefundEntity[];
  ledgerEntries: FinancialLedgerEntry[];
  webhooks: WebhookEventInboxRecord[];
  discrepancies: ReconciliationDiscrepancyRecord[];
  canManageRoute: boolean;
  canReleaseHold: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  async function handleRetryTransfer() {
    setBusy('retry');
    setFeedback(null);
    const res = await retryRouteTransferForBookingAction(booking.id);
    setBusy(null);
    if (res.error) setFeedback({ type: 'error', text: res.error });
    else {
      setFeedback({ type: 'success', text: 'Route transfer check/creation executed.' });
      router.refresh();
    }
  }

  async function handleReleaseHold() {
    setBusy('release');
    setFeedback(null);
    const res = await releaseTransferHoldAdminAction(booking.id);
    setBusy(null);
    if ('error' in res && res.error) setFeedback({ type: 'error', text: res.error });
    else {
      const cnt = 'releasedCount' in res ? res.releasedCount : 0;
      setFeedback({
        type: 'success',
        text: `Released ${cnt} held transfer(s). Bank settlement pending Razorpay confirmation.`,
      });
      router.refresh();
    }
  }

  const timeline = [
    { label: 'Booking Created', time: booking.created_at, status: booking.status },
    ...(booking.commission_locked_at || booking.commission_snapshot_at
      ? [{
          label: 'Commission Snapshot Frozen',
          time: booking.commission_locked_at || booking.commission_snapshot_at || booking.created_at,
          status: `${split.commissionPercentage}%`,
        }]
      : []),
    ...paymentLedgers.map((l) => ({
      label: `Payment ${l.payment_status.toUpperCase()} (${l.razorpay_payment_id})`,
      time: l.created_at,
      status: `₹${(l.gross_amount_paise / 100).toFixed(2)}`,
    })),
    ...transfers.map((t) => ({
      label: `Route Transfer ${t.transfer_status} (${t.razorpay_transfer_id || 'Queued'})`,
      time: t.released_at || t.settled_at || t.created_at,
      status: `₹${(t.amount_paise / 100).toFixed(2)} • ${t.on_hold ? 'ON HOLD' : t.settlement_status}`,
    })),
    ...refunds.map((r) => ({
      label: `Refund ${r.status} (${r.refund_type})`,
      time: r.completed_at || r.created_at,
      status: `₹${Number(r.approved_amount ?? r.requested_amount).toFixed(2)}`,
    })),
    ...reversals.map((rv) => ({
      label: `Transfer Reversal ${rv.status}`,
      time: rv.created_at,
      status: `₹${(rv.amount_paise / 100).toFixed(2)}`,
    })),
  ].sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());

  return (
    <div className="space-y-6 max-w-6xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div>
          <Link
            href="/admin/payments"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-cyan-400 hover:underline"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Payment Operations</span>
          </Link>
          <h1 className="text-2xl font-black text-white mt-1">
            Transaction Detail • {booking.booking_reference}
          </h1>
          <p className="text-xs text-slate-400 font-mono">
            Space: {spaceTitle} • Customer: {customerLabel} • Owner: {ownerLabel}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {canManageRoute && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={handleRetryTransfer}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-cyan-300 text-xs font-bold flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy === 'retry' ? 'animate-spin' : ''}`} />
              <span>Retry / Ensure Transfer</span>
            </button>
          )}
          {canReleaseHold && booking.status === 'completed' && transfers.some((t) => t.on_hold) && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={handleReleaseHold}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5"
            >
              <Unlock className="w-3.5 h-3.5" />
              <span>Release Transfer Hold</span>
            </button>
          )}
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
          {feedback.type === 'success' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Split Breakdown & Route Status */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-2 text-xs">
          <div className="font-bold text-slate-300 uppercase text-[11px]">Commission Split Snapshot</div>
          <div className="flex justify-between text-slate-300">
            <span>Gross Customer Payment</span>
            <span className="font-mono font-bold text-white">₹{split.grossAmountInr.toFixed(2)} ({split.grossAmountPaise}p)</span>
          </div>
          <div className="flex justify-between text-slate-300">
            <span>Customer Convenience Fee</span>
            <span className="font-mono text-emerald-400">₹0.00</span>
          </div>
          <div className="flex justify-between text-slate-300">
            <span>ParkXora Commission ({split.commissionPercentage}%)</span>
            <span className="font-mono font-bold text-purple-300">₹{split.platformCommissionInr.toFixed(2)}</span>
          </div>
          <div className="flex justify-between text-slate-300 border-t border-slate-800 pt-2">
            <span>Owner Net Share</span>
            <span className="font-mono font-bold text-emerald-300">₹{split.ownerShareInr.toFixed(2)}</span>
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-2 text-xs">
          <div className="font-bold text-slate-300 uppercase text-[11px]">Verified Razorpay Identifiers</div>
          {paymentLedgers.length === 0 ? (
            <p className="text-slate-500">No verified payment ledger recorded yet.</p>
          ) : (
            paymentLedgers.map((l) => (
              <div key={l.id} className="space-y-1 border-b border-slate-800 pb-2 last:border-0">
                <div className="text-slate-400">Order: <span className="font-mono text-white">{l.razorpay_order_id}</span></div>
                <div className="text-slate-400">Payment: <span className="font-mono text-white">{l.razorpay_payment_id}</span></div>
                <div className="text-slate-400">
                  GW Fee: ₹{((l.gateway_fee_paise || 0) / 100).toFixed(2)} • Route Fee: ₹{((l.route_fee_paise || 0) / 100).toFixed(2)}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-2 text-xs">
          <div className="font-bold text-slate-300 uppercase text-[11px] flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>Owner Route Account &amp; Reconciliation</span>
          </div>
          <div className="text-slate-400">
            Linked Account: <span className="font-mono text-white">{routeAccount?.razorpay_linked_account_id || 'None'}</span>
          </div>
          <div className="text-slate-400">
            Activation Status: <span className="font-mono text-amber-300">{routeAccount?.activation_status || 'NOT_STARTED'}</span>
          </div>
          <div className="text-slate-400">
            Discrepancies: <span className="font-mono text-white">{discrepancies.length} recorded</span>
          </div>
        </div>
      </div>

      {/* Timeline & Webhooks */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Clock className="w-4 h-4 text-cyan-400" />
            <span>Payment &amp; Transfer Timeline</span>
          </div>
          <div className="space-y-2 text-xs">
            {timeline.map((item, idx) => (
              <div key={idx} className="flex items-center justify-between p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                <div>
                  <div className="font-semibold text-white">{item.label}</div>
                  <div className="text-[10px] text-slate-500">{new Date(item.time).toLocaleString('en-IN')}</div>
                </div>
                <span className="font-mono text-cyan-300">{item.status}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
          <div className="text-sm font-bold text-white">Webhook Processing History ({webhooks.length})</div>
          {webhooks.length === 0 ? (
            <p className="text-xs text-slate-500">No webhook deliveries logged for this booking yet.</p>
          ) : (
            <div className="space-y-2 text-xs">
              {webhooks.map((w) => (
                <div key={w.id} className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 flex justify-between items-center">
                  <div>
                    <div className="font-mono font-bold text-purple-300">{w.event_type}</div>
                    <div className="text-[10px] text-slate-500 font-mono">ID: {w.razorpay_event_id}</div>
                  </div>
                  <span className="font-mono text-[10px] uppercase text-emerald-300">
                    {w.processing_status} ({w.processing_attempts}x)
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Double-Entry Ledger Entries */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
        <div className="text-sm font-bold text-white">Booking Ledger &amp; Adjustments ({ledgerEntries.length})</div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="text-slate-400 border-b border-slate-800 text-[10px] uppercase">
                <th className="py-2 px-3">Type</th>
                <th className="py-2 px-3">Debit → Credit</th>
                <th className="py-2 px-3 text-right">Amount</th>
                <th className="py-2 px-3">Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {ledgerEntries.map((l) => (
                <tr key={l.id}>
                  <td className="py-2 px-3 font-mono text-cyan-300">{l.entry_type}</td>
                  <td className="py-2 px-3 font-mono text-slate-300">{l.debit_account} → {l.credit_account}</td>
                  <td className="py-2 px-3 text-right font-mono font-bold text-white">₹{l.amount.toFixed(2)}</td>
                  <td className="py-2 px-3 text-slate-300">{l.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
