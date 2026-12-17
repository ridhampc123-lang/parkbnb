'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ReconciliationDiscrepancyRecord,
  ReconciliationRunRecord,
} from '@/types/database';
import {
  resolveReconciliationDiscrepancyAction,
  runFinancialReconciliationAction,
} from '@/server/actions/payment-route-actions';
import {
  Scale,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  ArrowLeft,
} from 'lucide-react';

export function ReconciliationClient({
  runs,
  discrepancies,
  canReconcile,
}: {
  runs: ReconciliationRunRecord[];
  discrepancies: ReconciliationDiscrepancyRecord[];
  canReconcile: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'open' | 'acknowledged' | 'resolved' | 'all'>('open');
  const [resolving, setResolving] = useState<ReconciliationDiscrepancyRecord | null>(null);
  const [note, setNote] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const visible = discrepancies.filter((d) => statusFilter === 'all' || d.status === statusFilter);

  async function handleRun() {
    setBusy(true);
    setFeedback(null);
    const res = await runFinancialReconciliationAction();
    setBusy(false);
    if ('error' in res && res.error) setFeedback({ type: 'error', text: res.error });
    else if ('run' in res) {
      setFeedback({
        type: 'success',
        text: `Reconciliation complete: scanned ${res.run?.checked_payments || 0} bookings/payments, found ${res.run?.discrepancy_count || 0} open discrepancy(ies).`,
      });
      router.refresh();
    }
  }

  async function handleResolve(status: 'acknowledged' | 'resolved') {
    if (!resolving) return;
    setBusy(true);
    const res = await resolveReconciliationDiscrepancyAction({
      discrepancyId: resolving.id,
      status,
      resolutionNote: note,
    });
    setBusy(false);
    if (res.error) setFeedback({ type: 'error', text: res.error });
    else {
      setFeedback({ type: 'success', text: `Discrepancy marked ${status} with immutable audit trail.` });
      setResolving(null);
      setNote('');
      router.refresh();
    }
  }

  return (
    <div className="space-y-6 max-w-7xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div>
          <Link
            href="/admin/payments"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-cyan-400 hover:underline"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Payments &amp; Commission</span>
          </Link>
          <h1 className="text-2xl font-black text-white mt-1 flex items-center gap-2">
            <Scale className="w-5 h-5 text-cyan-400" />
            <span>Financial Reconciliation &amp; Anomaly Detection</span>
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Compares Supabase ledgers against Razorpay payments, Route transfers, settlements, and refunds without silently altering totals.
          </p>
        </div>

        {canReconcile && (
          <button
            type="button"
            disabled={busy}
            onClick={handleRun}
            className="px-4 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            <span>{busy ? 'Running Check...' : 'Run Reconciliation Now'}</span>
          </button>
        )}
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

      {/* Recent Runs */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
        <div className="text-xs font-bold text-slate-300 uppercase">Recent Reconciliation Runs</div>
        {runs.length === 0 ? (
          <p className="text-xs text-slate-500">No reconciliation runs executed yet.</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            {runs.slice(0, 6).map((r) => (
              <div key={r.id} className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <div className="font-mono text-cyan-300">{new Date(r.created_at).toLocaleString('en-IN')}</div>
                <div className="text-slate-300 mt-1">
                  Checked: <strong>{r.checked_payments}</strong> • Discrepancies:{' '}
                  <strong className={r.discrepancy_count > 0 ? 'text-amber-300' : 'text-emerald-400'}>
                    {r.discrepancy_count}
                  </strong>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Discrepancy Filter & Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-bold text-white">Detected Discrepancies ({visible.length})</h2>
          <div className="flex gap-1.5 text-xs">
            {(['open', 'acknowledged', 'resolved', 'all'] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setStatusFilter(s)}
                className={`px-3 py-1 rounded-lg font-bold capitalize ${
                  statusFilter === s ? 'bg-cyan-600 text-white' : 'bg-slate-800 text-slate-400'
                }`}
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400 uppercase text-[10px]">
                <th className="py-3 px-4">Type</th>
                <th className="py-3 px-4">Severity</th>
                <th className="py-3 px-4">Booking</th>
                <th className="py-3 px-4">Description</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-500">
                    No discrepancies in this bucket.
                  </td>
                </tr>
              ) : (
                visible.map((d) => (
                  <tr key={d.id}>
                    <td className="py-3 px-4 font-mono text-amber-300">{d.discrepancy_type}</td>
                    <td className="py-3 px-4 uppercase font-bold text-[10px] text-rose-300">{d.severity}</td>
                    <td className="py-3 px-4 font-mono">
                      {d.booking_id ? (
                        <Link href={`/admin/payments/${d.booking_id}`} className="text-cyan-400 hover:underline">
                          {d.booking_id.slice(0, 8)}
                        </Link>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-3 px-4 text-slate-300 max-w-md">{d.details}</td>
                    <td className="py-3 px-4 font-mono text-[10px] uppercase text-slate-300">{d.status}</td>
                    <td className="py-3 px-4 text-right">
                      {canReconcile && d.status !== 'resolved' && (
                        <button
                          type="button"
                          onClick={() => setResolving(d)}
                          className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[11px] font-bold"
                        >
                          Resolve / Trace
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {resolving && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl p-6 max-w-md w-full space-y-4">
            <h3 className="text-base font-bold text-white">Traceable Discrepancy Resolution</h3>
            <p className="text-xs text-slate-400">
              Type: <strong>{resolving.discrepancy_type}</strong> — {resolving.details}
            </p>
            <textarea
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Document investigation findings and corrective action (min 5 chars)..."
              className="w-full p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResolving(null)}
                className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs font-bold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleResolve('acknowledged')}
                className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-bold"
              >
                Acknowledge
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleResolve('resolved')}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold"
              >
                Mark Resolved
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
