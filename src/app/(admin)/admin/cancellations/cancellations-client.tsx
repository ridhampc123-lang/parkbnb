'use client';

import { useState, useMemo, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { PaginationControls, paginateItems } from '@/components/ui/pagination-controls';
import {
  RotateCcw,
  Search,
  Filter,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ShieldAlert,
  Clock,
  FileText,
  Send,
  RefreshCw,
  Ban,
  Plus,
  Loader2,
  Eye,
  X,
  IndianRupee,
  History,
} from 'lucide-react';
import {
  adminMarkRequestUnderReviewAction,
  adminAddNoteOrEscalateAction,
  adminRejectCancellationAction,
  adminApproveCancellationAndRefundAction,
  adminRetryRefundAction,
  adminReconcileRefundAction,
  adminRestrictOrSuspendOwnerAction,
  adminCreatePolicyVersionAction,
} from '@/server/actions/cancellation-actions';
import {
  CancellationAuditLog,
  CancellationDashboardMetrics,
  CancellationPolicy,
  CancellationRequest,
  CancellationRequestType,
  CancellationStatus,
  OwnerRestrictionStatus,
  RefundEntity,
  RefundStatus,
  SupportTicket,
} from '@/types/database';

interface EnrichedRequest extends CancellationRequest {
  eligibility?: {
    eligible: boolean;
    capturedAmount: number;
    alreadyRefundedAmount: number;
    maxRefundableAmount: number;
    recommendedAmount: number;
    recommendedMode: 'none' | 'full' | 'partial';
    policyBasis: string;
  } | null;
  acceptance?: {
    policy_version: string;
    accepted_at: string;
  } | null;
  refunds?: RefundEntity[];
  auditLogs?: CancellationAuditLog[];
}

export function CancellationsClient({
  initialMetrics,
  initialRequests,
  initialRefunds,
  initialPolicies,
  initialHosts,
  supportTickets,
}: {
  initialMetrics: CancellationDashboardMetrics;
  initialRequests: EnrichedRequest[];
  initialRefunds: RefundEntity[];
  initialPolicies: CancellationPolicy[];
  initialHosts: any[];
  supportTickets: SupportTicket[];
}) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<'requests' | 'refunds' | 'policies' | 'owners'>('requests');
  const [requests, setRequests] = useState<EnrichedRequest[]>(initialRequests);
  const [refunds, setRefunds] = useState<RefundEntity[]>(initialRefunds);
  const [policies, setPolicies] = useState<CancellationPolicy[]>(initialPolicies);

  useEffect(() => {
    setRequests(initialRequests);
  }, [initialRequests]);
  useEffect(() => {
    setRefunds(initialRefunds);
  }, [initialRefunds]);
  useEffect(() => {
    setPolicies(initialPolicies);
  }, [initialPolicies]);

  // Filters
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | CancellationRequestType>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | CancellationStatus>('all');
  const [refundFilter, setRefundFilter] = useState<'all' | RefundStatus>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // Selected request detail drawer/modal
  const [selectedReq, setSelectedReq] = useState<EnrichedRequest | null>(null);
  const [decisionReason, setDecisionReason] = useState('');
  const [refundMode, setRefundMode] = useState<'none' | 'full' | 'partial'>('none');
  const [partialAmount, setPartialAmount] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Policy creation form
  const [policyName, setPolicyName] = useState('ParkBnB Restricted Booking Protection Policy');
  const [policyVersion, setPolicyVersion] = useState('');
  const [policyDescription, setPolicyDescription] = useState('');
  const [policyContent, setPolicyContent] = useState('');

  const filteredRequests = useMemo(() => {
    return requests.filter((r) => {
      if (typeFilter !== 'all' && r.request_type !== typeFilter) return false;
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (refundFilter !== 'all') {
        const hasMatchingRefund = (r.refunds || []).some((ref) => ref.status === refundFilter);
        if (!hasMatchingRefund) return false;
      }
      if (dateFrom && new Date(r.created_at) < new Date(dateFrom)) return false;
      if (dateTo && new Date(r.created_at) > new Date(dateTo + 'T23:59:59Z')) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const match =
          r.booking_id.toLowerCase().includes(q) ||
          r.booking?.booking_reference?.toLowerCase().includes(q) ||
          r.booking?.customer_public_id?.toLowerCase().includes(q) ||
          r.booking?.customer_display_name?.toLowerCase().includes(q) ||
          r.booking?.owner_public_id?.toLowerCase().includes(q) ||
          r.reason.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [requests, typeFilter, statusFilter, refundFilter, dateFrom, dateTo, search]);

  const filteredRefunds = useMemo(() => {
    return refunds.filter((f) => {
      if (refundFilter !== 'all' && f.status !== refundFilter) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const match =
          f.booking_id.toLowerCase().includes(q) ||
          f.booking?.booking_reference?.toLowerCase().includes(q) ||
          (f.provider_refund_id && f.provider_refund_id.toLowerCase().includes(q)) ||
          f.reason.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [refunds, refundFilter, search]);

  const [requestsPage, setRequestsPage] = useState(1);
  const [refundsPage, setRefundsPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);

  useEffect(() => {
    setRequestsPage(1);
    setRefundsPage(1);
  }, [typeFilter, statusFilter, refundFilter, dateFrom, dateTo, search]);

  const paginatedRequests = useMemo(
    () => paginateItems(filteredRequests, requestsPage, pageSize),
    [filteredRequests, requestsPage, pageSize]
  );

  const paginatedRefunds = useMemo(
    () => paginateItems(filteredRefunds, refundsPage, pageSize),
    [filteredRefunds, refundsPage, pageSize]
  );

  function openInspector(req: EnrichedRequest) {
    setSelectedReq(req);
    setDecisionReason('');
    setNoteInput('');
    setRefundMode(req.eligibility?.recommendedMode || 'none');
    setPartialAmount(req.eligibility?.recommendedAmount ? String(req.eligibility.recommendedAmount) : '');
  }

  async function handleMarkUnderReview(reqId: string) {
    setLoading(true);
    setFeedback(null);
    const res = await adminMarkRequestUnderReviewAction({ requestId: reqId, note: noteInput || undefined });
    setLoading(false);
    if (res.error) {
      setFeedback({ type: 'error', message: res.error });
    } else if (res.request) {
      setRequests((prev) => prev.map((r) => (r.id === reqId ? { ...r, ...res.request } : r)));
      if (selectedReq?.id === reqId) setSelectedReq((p) => (p ? { ...p, ...res.request } : null));
      setFeedback({ type: 'success', message: 'Request moved to under_review.' });
      router.refresh();
    }
  }

  async function handleNoteAction(action: 'add_note' | 'request_info' | 'escalate') {
    if (!selectedReq) return;
    if (noteInput.trim().length < 3) {
      setFeedback({ type: 'error', message: 'Please enter at least 3 characters in the note/message box.' });
      return;
    }
    setLoading(true);
    setFeedback(null);
    const res = await adminAddNoteOrEscalateAction({
      requestId: selectedReq.id,
      action,
      note: noteInput.trim(),
    });
    setLoading(false);
    if (res.error) {
      setFeedback({ type: 'error', message: res.error });
    } else if (res.request) {
      setRequests((prev) => prev.map((r) => (r.id === selectedReq.id ? { ...r, ...res.request } : r)));
      setSelectedReq((p) => (p ? { ...p, ...res.request } : null));
      setNoteInput('');
      setFeedback({ type: 'success', message: `Action (${action.replace(/_/g, ' ')}) recorded in audit trail.` });
      router.refresh();
    }
  }

  async function handleReject() {
    if (!selectedReq) return;
    if (decisionReason.trim().length < 5) {
      setFeedback({ type: 'error', message: 'Decision reason (min 5 chars) is mandatory to reject.' });
      return;
    }
    if (!confirm('Reject this cancellation request? The booking will remain active/confirmed under accepted policy.')) {
      return;
    }
    setLoading(true);
    setFeedback(null);
    const res = await adminRejectCancellationAction({
      requestId: selectedReq.id,
      decisionReason: decisionReason.trim(),
    });
    setLoading(false);
    if (res.error) {
      setFeedback({ type: 'error', message: res.error });
    } else if (res.request) {
      setRequests((prev) => prev.map((r) => (r.id === selectedReq.id ? { ...r, ...res.request } : r)));
      setSelectedReq(null);
      setFeedback({ type: 'success', message: 'Cancellation request rejected and audited.' });
      router.refresh();
    }
  }

  async function handleApproveAndRefund() {
    if (!selectedReq) return;
    if (decisionReason.trim().length < 5) {
      setFeedback({ type: 'error', message: 'Decision explanation (min 5 chars) is mandatory before approving.' });
      return;
    }
    if (
      !confirm(
        `Approve cancellation for ${selectedReq.booking?.booking_reference || selectedReq.booking_id} with refund mode "${refundMode.toUpperCase()}"?`
      )
    ) {
      return;
    }
    setLoading(true);
    setFeedback(null);
    const res = await adminApproveCancellationAndRefundAction({
      requestId: selectedReq.id,
      decisionReason: decisionReason.trim(),
      refundMode,
      partialAmount: refundMode === 'partial' ? Number(partialAmount) : undefined,
    });
    setLoading(false);
    if (res.error) {
      setFeedback({ type: 'error', message: res.error });
    } else {
      if (res.request) {
        setRequests((prev) =>
          prev.map((r) =>
            r.id === selectedReq.id
              ? { ...r, ...res.request, refunds: res.refund ? [res.refund, ...(r.refunds || [])] : r.refunds }
              : r
          )
        );
      }
      if (res.refund) {
        setRefunds((prev) => [res.refund!, ...prev.filter((f) => f.id !== res.refund!.id)]);
      }
      setSelectedReq(null);
      setFeedback({
        type: 'success',
        message: res.refund
          ? `Cancellation approved. Refund status: ${res.refund.status.toUpperCase()}${res.refund.failure_reason ? ` (${res.refund.failure_reason})` : ''}.`
          : 'Cancellation approved without refund.',
      });
      router.refresh();
    }
  }

  async function handleRetryRefund(refundId: string) {
    if (!confirm('Retry this refund with Razorpay using idempotency key?')) return;
    setLoading(true);
    setFeedback(null);
    const res = await adminRetryRefundAction(refundId);
    setLoading(false);
    if (res.refund) {
      setRefunds((prev) => prev.map((r) => (r.id === refundId ? res.refund! : r)));
    }
    if (!res.success) {
      setFeedback({ type: 'error', message: res.error || 'Refund retry failed and remains queued for review.' });
    } else {
      setFeedback({ type: 'success', message: `Refund updated: ${res.refund?.status}` });
      router.refresh();
    }
  }

  async function handleReconcileRefund(refundId: string) {
    setLoading(true);
    setFeedback(null);
    const res = await adminReconcileRefundAction(refundId);
    setLoading(false);
    if ('refund' in res && res.refund) {
      const updatedRefund = res.refund;
      setRefunds((prev) => prev.map((r) => (r.id === refundId ? updatedRefund : r)));
    }
    if (!('success' in res) || !res.success) {
      setFeedback({ type: 'error', message: res.error || 'Reconciliation failed.' });
    } else {
      setFeedback({
        type: 'success',
        message: `Reconciled refund status: ${'refund' in res && res.refund ? res.refund.status : 'updated'}`,
      });
      router.refresh();
    }
  }

  async function handleOwnerRestriction(ownerId: string, status: OwnerRestrictionStatus) {
    const reason = prompt(`Enter mandatory audit reason to set owner restriction status to "${status}":`);
    if (!reason || reason.trim().length < 5) return;
    setLoading(true);
    const res = await adminRestrictOrSuspendOwnerAction({
      ownerId,
      restrictionStatus: status,
      reason: reason.trim(),
    });
    setLoading(false);
    if (res.error) {
      setFeedback({ type: 'error', message: res.error });
    } else {
      setFeedback({ type: 'success', message: `Owner standing updated to "${status}" and audited.` });
      router.refresh();
    }
  }

  async function handleCreatePolicy(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setFeedback(null);
    const res = await adminCreatePolicyVersionAction({
      name: policyName,
      policyVersion,
      description: policyDescription,
      policyContent,
      activateImmediately: true,
    });
    setLoading(false);
    if (res.error) {
      setFeedback({ type: 'error', message: res.error });
    } else if ('policy' in res && res.policy) {
      const createdPolicy = res.policy;
      setPolicies((prev) => [createdPolicy, ...prev.map((p) => ({ ...p, is_active: false }))]);
      setPolicyVersion('');
      setPolicyDescription('');
      setPolicyContent('');
      setFeedback({ type: 'success', message: `Policy ${createdPolicy.policy_version} created and activated.` });
      router.refresh();
    }
  }

  const relatedTickets = selectedReq
    ? supportTickets.filter((t) => t.booking_id === selectedReq.booking_id)
    : [];

  return (
    <div className="space-y-6 max-w-7xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <span className="text-[11px] font-mono text-purple-400 uppercase tracking-wider font-semibold">
            Booking Protection &amp; Financial Governance
          </span>
          <h1 className="text-2xl font-black text-white mt-1">Cancellation &amp; Refund Management</h1>
          <p className="text-xs text-slate-400 mt-1">
            Review customer &amp; owner cancellation requests, enforce versioned policies, execute Razorpay refunds, and audit every decision.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5 bg-slate-900 border border-slate-800 p-1 rounded-xl text-xs font-bold">
          {[
            { id: 'requests', label: `Requests (${requests.length})` },
            { id: 'refunds', label: `Refunds (${refunds.length})` },
            { id: 'owners', label: 'Owner Violations' },
            { id: 'policies', label: `Policies (${policies.length})` },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`px-3 py-1.5 rounded-lg transition-colors ${
                activeTab === tab.id ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl text-xs font-semibold flex items-center justify-between border ${
            feedback.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          <span>{feedback.message}</span>
          <button onClick={() => setFeedback(null)} className="text-slate-400 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 10 Live Dashboard Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {[
          { label: 'Total Requests', value: initialMetrics.totalRequests, color: 'text-white' },
          { label: 'Pending Customer', value: initialMetrics.pendingCustomerRequests, color: 'text-amber-400' },
          { label: 'Pending Owner', value: initialMetrics.pendingOwnerRequests, color: 'text-rose-400' },
          { label: 'Approved Cancels', value: initialMetrics.approvedCancellations, color: 'text-emerald-400' },
          { label: 'Rejected Requests', value: initialMetrics.rejectedRequests, color: 'text-slate-300' },
          { label: 'Refunds Pending', value: initialMetrics.refundsPending, color: 'text-amber-300' },
          { label: 'Refunds Processing', value: initialMetrics.refundsProcessing, color: 'text-blue-400' },
          { label: 'Refunds Completed', value: initialMetrics.refundsCompleted, color: 'text-emerald-400' },
          { label: 'Failed Refunds', value: initialMetrics.failedRefunds, color: 'text-rose-400' },
          { label: 'Owner Cancel Rate', value: `${initialMetrics.ownerCancellationRate}%`, color: 'text-purple-300' },
        ].map((kpi) => (
          <div key={kpi.label} className="bg-slate-900 border border-slate-800 rounded-xl p-3.5 space-y-1">
            <span className="text-[10px] uppercase font-mono text-slate-400 block">{kpi.label}</span>
            <div className={`text-xl font-black font-mono ${kpi.color}`}>{kpi.value}</div>
          </div>
        ))}
      </div>

      {/* Filters Bar */}
      {(activeTab === 'requests' || activeTab === 'refunds') && (
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 text-xs">
          <div className="lg:col-span-2 relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Booking ID, ref, customer, owner..."
              className="w-full pl-8 pr-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white placeholder-slate-500"
            />
          </div>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as any)}
            className="px-2.5 py-2 bg-slate-950 border border-slate-800 rounded-lg text-slate-200"
          >
            <option value="all">All Request Types</option>
            <option value="customer_request">Customer Request</option>
            <option value="owner_unavailable">Owner Unavailable</option>
            <option value="platform_failure">Platform Failure</option>
            <option value="safety_issue">Safety Issue</option>
            <option value="admin_initiated">Admin Initiated</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as any)}
            className="px-2.5 py-2 bg-slate-950 border border-slate-800 rounded-lg text-slate-200"
          >
            <option value="all">All Request Statuses</option>
            <option value="submitted">Submitted</option>
            <option value="under_review">Under Review</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
            <option value="cancelled_by_customer">Withdrawn</option>
            <option value="completed">Completed</option>
          </select>

          <select
            value={refundFilter}
            onChange={(e) => setRefundFilter(e.target.value as any)}
            className="px-2.5 py-2 bg-slate-950 border border-slate-800 rounded-lg text-slate-200"
          >
            <option value="all">All Refund Statuses</option>
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="processing">Processing</option>
            <option value="completed">Completed</option>
            <option value="failed">Failed</option>
            <option value="retry_pending">Retry Pending</option>
            <option value="manual_review">Manual Review</option>
          </select>

          <div className="flex gap-1.5">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-1/2 px-2 py-2 bg-slate-950 border border-slate-800 rounded-lg text-slate-300 text-[11px]"
              aria-label="From date"
            />
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-1/2 px-2 py-2 bg-slate-950 border border-slate-800 rounded-lg text-slate-300 text-[11px]"
              aria-label="To date"
            />
          </div>
        </div>
      )}

      {/* TAB 1: CANCELLATION REQUESTS TABLE */}
      {activeTab === 'requests' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-950 border-b border-slate-800 text-slate-400 font-mono uppercase text-[10px]">
                <tr>
                  <th className="p-3.5">Date</th>
                  <th className="p-3.5">Booking</th>
                  <th className="p-3.5">Type &amp; Requester</th>
                  <th className="p-3.5">Reason</th>
                  <th className="p-3.5">Status</th>
                  <th className="p-3.5">Refund</th>
                  <th className="p-3.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 text-slate-300">
                {filteredRequests.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-10 text-center text-slate-500">
                      No cancellation requests match the selected filters.
                    </td>
                  </tr>
                ) : (
                  paginatedRequests.items.map((req) => {
                    const latestRefund = (req.refunds || [])[0];
                    return (
                      <tr key={req.id} className="hover:bg-slate-800/40">
                        <td className="p-3.5 font-mono text-[11px] text-slate-400">
                          {new Date(req.created_at).toLocaleDateString('en-IN')}
                        </td>
                        <td className="p-3.5">
                          <div className="font-mono font-bold text-accent">
                            {req.booking?.booking_reference || req.booking_id.slice(0, 8)}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            ₹{Number(req.booking?.total_amount || 0).toFixed(2)} • {req.booking?.customer_display_name || req.booking?.customer_public_id || 'Driver'}
                          </div>
                        </td>
                        <td className="p-3.5">
                          <span
                            className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                              req.request_type === 'owner_unavailable'
                                ? 'bg-rose-500/20 text-rose-300'
                                : 'bg-purple-500/20 text-purple-300'
                            }`}
                          >
                            {req.request_type.replace(/_/g, ' ')}
                          </span>
                          <div className="text-[10px] text-slate-400 mt-0.5 capitalize">{req.requester_role}</div>
                        </td>
                        <td className="p-3.5 max-w-xs truncate">{req.reason}</td>
                        <td className="p-3.5">
                          <span
                            className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                              req.status === 'approved' || req.status === 'completed'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : req.status === 'rejected'
                                  ? 'bg-rose-500/20 text-rose-300'
                                  : 'bg-amber-500/20 text-amber-300'
                            }`}
                          >
                            {req.status.replace(/_/g, ' ')}
                          </span>
                        </td>
                        <td className="p-3.5 font-mono text-[11px]">
                          {latestRefund ? (
                            <span className="text-emerald-300">
                              ₹{Number(latestRefund.approved_amount ?? latestRefund.requested_amount).toFixed(2)} ({latestRefund.status})
                            </span>
                          ) : (
                            <span className="text-slate-500">None</span>
                          )}
                        </td>
                        <td className="p-3.5 text-right">
                          <button
                            onClick={() => openInspector(req)}
                            className="px-3 py-1.5 rounded-lg bg-purple-600/20 hover:bg-purple-600/30 text-purple-300 border border-purple-500/30 text-[11px] font-bold inline-flex items-center gap-1"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Inspect</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <PaginationControls
            currentPage={paginatedRequests.page}
            totalItems={paginatedRequests.totalItems}
            pageSize={paginatedRequests.pageSize}
            onPageChange={setRequestsPage}
            onPageSizeChange={setPageSize}
            itemLabel="requests"
            tone="dark"
            className="rounded-none border-x-0 border-b-0"
          />
        </div>
      )}

      {/* TAB 2: REFUNDS LEDGER & RETRY QUEUE */}
      {activeTab === 'refunds' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-950 border-b border-slate-800 text-slate-400 font-mono uppercase text-[10px]">
                <tr>
                  <th className="p-3.5">Created</th>
                  <th className="p-3.5">Booking</th>
                  <th className="p-3.5">Provider Ref</th>
                  <th className="p-3.5">Type &amp; Reason</th>
                  <th className="p-3.5">Status</th>
                  <th className="p-3.5 text-right">Amount</th>
                  <th className="p-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 text-slate-300">
                {filteredRefunds.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-10 text-center text-slate-500">
                      No refund records found.
                    </td>
                  </tr>
                ) : (
                  paginatedRefunds.items.map((ref) => (
                    <tr key={ref.id} className="hover:bg-slate-800/40">
                      <td className="p-3.5 font-mono text-[11px] text-slate-400">
                        {new Date(ref.created_at).toLocaleString('en-IN')}
                      </td>
                      <td className="p-3.5 font-mono font-bold text-accent">
                        {ref.booking?.booking_reference || ref.booking_id.slice(0, 8)}
                      </td>
                      <td className="p-3.5 font-mono text-[11px]">
                        {ref.provider_refund_id || <span className="text-slate-500">Not issued yet</span>}
                      </td>
                      <td className="p-3.5">
                        <div className="font-semibold text-white">{ref.refund_type.replace(/_/g, ' ')}</div>
                        <div className="text-[11px] text-slate-400 max-w-xs truncate">{ref.reason}</div>
                        {ref.failure_reason && (
                          <div className="text-[10px] text-rose-400 mt-0.5">{ref.failure_reason}</div>
                        )}
                      </td>
                      <td className="p-3.5">
                        <span
                          className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                            ref.status === 'completed'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : ref.status === 'failed' || ref.status === 'manual_review' || ref.status === 'retry_pending'
                                ? 'bg-rose-500/20 text-rose-300'
                                : 'bg-amber-500/20 text-amber-300'
                          }`}
                        >
                          {ref.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="p-3.5 text-right font-mono font-bold text-white">
                        ₹{Number(ref.approved_amount ?? ref.requested_amount).toFixed(2)}
                      </td>
                      <td className="p-3.5 text-right">
                        <div className="inline-flex gap-1.5">
                          {(ref.status === 'failed' || ref.status === 'retry_pending' || ref.status === 'manual_review') && (
                            <button
                              onClick={() => handleRetryRefund(ref.id)}
                              disabled={loading}
                              className="px-2.5 py-1 rounded-lg bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border border-rose-500/30 text-[11px] font-bold inline-flex items-center gap-1"
                            >
                              <RefreshCw className="w-3 h-3" />
                              <span>Retry</span>
                            </button>
                          )}
                          {ref.provider_refund_id && ref.status !== 'completed' && (
                            <button
                              onClick={() => handleReconcileRefund(ref.id)}
                              disabled={loading}
                              className="px-2.5 py-1 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 border border-blue-500/30 text-[11px] font-bold"
                            >
                              Reconcile
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <PaginationControls
            currentPage={paginatedRefunds.page}
            totalItems={paginatedRefunds.totalItems}
            pageSize={paginatedRefunds.pageSize}
            onPageChange={setRefundsPage}
            onPageSizeChange={setPageSize}
            itemLabel="refunds"
            tone="dark"
            className="rounded-none border-x-0 border-b-0"
          />
        </div>
      )}

      {/* TAB 3: REPEATED OWNER CANCELLATIONS & RESTRICTIONS */}
      {activeTab === 'owners' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-950 border-b border-slate-800 text-slate-400 font-mono uppercase text-[10px]">
                <tr>
                  <th className="p-3.5">Owner</th>
                  <th className="p-3.5">Owner ID</th>
                  <th className="p-3.5">Unavailable Reports</th>
                  <th className="p-3.5">Standing</th>
                  <th className="p-3.5 text-right">Enforcement</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 text-slate-300">
                {initialHosts.map((h) => {
                  const ownerId = h.provider.id;
                  const reportCount = requests.filter(
                    (r) => r.request_type === 'owner_unavailable' && r.booking?.provider_id === ownerId
                  ).length;
                  const standing = h.provider.booking_restriction_status || 'none';
                  return (
                    <tr key={ownerId} className="hover:bg-slate-800/40">
                      <td className="p-3.5">
                        <div className="font-bold text-white">{h.provider.business_name || h.profile.full_name}</div>
                        <div className="text-[11px] text-slate-400">{h.profile.email}</div>
                      </td>
                      <td className="p-3.5 font-mono text-purple-300">{h.provider.owner_public_id || ownerId.slice(0, 8)}</td>
                      <td className="p-3.5 font-mono font-bold text-amber-300">{reportCount}</td>
                      <td className="p-3.5">
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-slate-800 text-slate-200">
                          {standing}
                        </span>
                      </td>
                      <td className="p-3.5 text-right space-x-1.5">
                        <button
                          onClick={() => handleOwnerRestriction(ownerId, 'warned')}
                          className="px-2.5 py-1 rounded-lg bg-amber-600/20 text-amber-300 border border-amber-500/30 text-[11px] font-bold"
                        >
                          Warn
                        </button>
                        <button
                          onClick={() => handleOwnerRestriction(ownerId, 'restricted')}
                          className="px-2.5 py-1 rounded-lg bg-orange-600/20 text-orange-300 border border-orange-500/30 text-[11px] font-bold"
                        >
                          Restrict
                        </button>
                        <button
                          onClick={() => handleOwnerRestriction(ownerId, 'suspended')}
                          className="px-2.5 py-1 rounded-lg bg-rose-600/20 text-rose-300 border border-rose-500/30 text-[11px] font-bold"
                        >
                          Suspend
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: VERSIONED CANCELLATION POLICIES */}
      {activeTab === 'policies' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4">
            <h2 className="text-sm font-bold text-white">Published Policy Versions</h2>
            <div className="space-y-3 text-xs">
              {policies.map((p) => (
                <div key={p.id} className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-white">{p.name}</span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-purple-300">{p.policy_version}</span>
                      {p.is_active && (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300">
                          Active
                        </span>
                      )}
                    </div>
                  </div>
                  <p className="text-slate-400">{p.description}</p>
                </div>
              ))}
            </div>
          </div>

          <form onSubmit={handleCreatePolicy} className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-3 text-xs">
            <h2 className="text-sm font-bold text-white">Publish New Policy Version</h2>
            <div>
              <label className="block text-slate-400 mb-1">Policy Name</label>
              <input
                type="text"
                required
                value={policyName}
                onChange={(e) => setPolicyName(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Policy Version (e.g. v1.1.0)</label>
              <input
                type="text"
                required
                value={policyVersion}
                onChange={(e) => setPolicyVersion(e.target.value)}
                placeholder="v1.1.0"
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Short Summary</label>
              <textarea
                rows={2}
                required
                value={policyDescription}
                onChange={(e) => setPolicyDescription(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Full Policy Terms</label>
              <textarea
                rows={4}
                required
                value={policyContent}
                onChange={(e) => setPolicyContent(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="px-4 py-2 bg-purple-600 hover:bg-purple-500 text-white font-bold rounded-lg"
            >
              Publish &amp; Activate Version
            </button>
          </form>
        </div>
      )}

      {/* REQUEST DETAIL & DECISION MODAL */}
      {selectedReq && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-3xl max-h-[90vh] overflow-y-auto p-6 space-y-5 text-xs">
            <div className="flex items-start justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white">
                  Cancellation Review: {selectedReq.booking?.booking_reference || selectedReq.booking_id}
                </h3>
                <p className="text-[11px] text-slate-400 font-mono mt-0.5">
                  Request ID: {selectedReq.id} • Type: {selectedReq.request_type} • Status: {selectedReq.status}
                </p>
              </div>
              <button onClick={() => setSelectedReq(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Info Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-1">
                <div className="font-bold text-purple-300 uppercase text-[10px]">Booking &amp; Policy Evidence</div>
                <div>Location: {selectedReq.booking?.space?.title || 'Parking Bay'}</div>
                <div>Schedule: {selectedReq.booking ? new Date(selectedReq.booking.start_time).toLocaleString('en-IN') : 'N/A'}</div>
                <div>Accepted Policy: <strong className="font-mono">{selectedReq.acceptance?.policy_version || selectedReq.booking?.accepted_policy_version || 'v1.0.0'}</strong></div>
                <div>Accepted At: {selectedReq.acceptance?.accepted_at ? new Date(selectedReq.acceptance.accepted_at).toLocaleString('en-IN') : 'Pre-migration'}</div>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-1">
                <div className="font-bold text-emerald-300 uppercase text-[10px]">Payment &amp; Refund Eligibility</div>
                <div>Customer: {selectedReq.booking?.customer_display_name || selectedReq.booking?.customer_public_id || selectedReq.booking?.customer_id}</div>
                <div>Owner: {selectedReq.booking?.owner_public_id || selectedReq.booking?.provider_id}</div>
                <div>Captured: ₹{selectedReq.eligibility?.capturedAmount.toFixed(2) || '0.00'} • Prior Refunds: ₹{selectedReq.eligibility?.alreadyRefundedAmount.toFixed(2) || '0.00'}</div>
                <div>Max Eligible Refund: <strong className="text-emerald-400">₹{selectedReq.eligibility?.maxRefundableAmount.toFixed(2) || '0.00'}</strong></div>
                <div className="text-[11px] text-slate-400">{selectedReq.eligibility?.policyBasis}</div>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-1">
              <div className="font-bold text-white">Reason &amp; Explanation</div>
              <div className="text-slate-200 font-semibold">{selectedReq.reason}</div>
              {selectedReq.description && <p className="text-slate-400">{selectedReq.description}</p>}
              {selectedReq.internal_notes && (
                <div className="mt-2 p-2 rounded bg-slate-900 border border-slate-800 text-[11px] text-amber-200 whitespace-pre-line">
                  {selectedReq.internal_notes}
                </div>
              )}
            </div>

            {relatedTickets.length > 0 && (
              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-1">
                <div className="font-bold text-cyan-300">Related Support Tickets ({relatedTickets.length})</div>
                {relatedTickets.map((t) => (
                  <div key={t.id} className="text-[11px] text-slate-300">
                    {t.ticket_number}: {t.subject} ({t.status})
                  </div>
                ))}
              </div>
            )}

            {/* Internal Note / Escalate / Request Info */}
            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
              <div className="font-bold text-white">Notes, Info Requests &amp; Escalation</div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={noteInput}
                  onChange={(e) => setNoteInput(e.target.value)}
                  placeholder="Add internal note, info request, or escalation summary..."
                  className="flex-1 px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white"
                />
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleNoteAction('add_note')}
                  className="px-3 py-2 bg-slate-800 hover:bg-slate-700 rounded-lg font-bold"
                >
                  Add Note
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleNoteAction('request_info')}
                  className="px-3 py-2 bg-blue-600/20 text-blue-300 border border-blue-500/30 rounded-lg font-bold"
                >
                  Request Info
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleNoteAction('escalate')}
                  className="px-3 py-2 bg-amber-600/20 text-amber-300 border border-amber-500/30 rounded-lg font-bold"
                >
                  Escalate
                </button>
              </div>
            </div>

            {/* Decision Form */}
            {(selectedReq.status === 'submitted' || selectedReq.status === 'under_review') && (
              <div className="p-4 rounded-xl bg-slate-950 border border-purple-500/30 space-y-3">
                <div className="font-bold text-white">Administrative Decision (Audited)</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-400 mb-1">Refund Action</label>
                    <select
                      value={refundMode}
                      onChange={(e) => setRefundMode(e.target.value as any)}
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white"
                    >
                      <option value="none">No Refund (Cancel Only / Policy Restricted)</option>
                      <option value="full">Approve Full Refund (₹{selectedReq.eligibility?.maxRefundableAmount.toFixed(2) || '0.00'})</option>
                      <option value="partial">Approve Partial Refund</option>
                    </select>
                  </div>
                  {refundMode === 'partial' && (
                    <div>
                      <label className="block text-slate-400 mb-1">Partial Refund Amount (INR)</label>
                      <input
                        type="number"
                        step="0.01"
                        min={1}
                        max={selectedReq.eligibility?.maxRefundableAmount || 0}
                        value={partialAmount}
                        onChange={(e) => setPartialAmount(e.target.value)}
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white font-mono"
                      />
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-slate-400 mb-1">Mandatory Decision Reason</label>
                  <textarea
                    rows={2}
                    value={decisionReason}
                    onChange={(e) => setDecisionReason(e.target.value)}
                    placeholder="Provide clear audit justification for approval or rejection..."
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white"
                  />
                </div>

                <div className="flex flex-wrap justify-end gap-2">
                  {selectedReq.status === 'submitted' && (
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => handleMarkUnderReview(selectedReq.id)}
                      className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg font-bold"
                    >
                      Mark Under Review
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={loading}
                    onClick={handleReject}
                    className="px-4 py-2 bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border border-rose-500/30 rounded-lg font-bold"
                  >
                    Reject Cancellation
                  </button>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={handleApproveAndRefund}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg font-bold"
                  >
                    Approve Cancellation{refundMode !== 'none' ? ' & Process Razorpay Refund' : ''}
                  </button>
                </div>
              </div>
            )}

            {/* Audit Trail */}
            {selectedReq.auditLogs && selectedReq.auditLogs.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-bold text-slate-400 uppercase text-[10px]">Cancellation Audit History</div>
                <div className="space-y-1 max-h-40 overflow-y-auto">
                  {selectedReq.auditLogs.map((log) => (
                    <div key={log.id} className="p-2 rounded bg-slate-950 border border-slate-800 flex justify-between gap-2 text-[11px]">
                      <span>
                        <strong className="text-purple-300">{log.action}</strong> ({log.actor_role}) — {log.reason}
                      </span>
                      <span className="font-mono text-slate-500 shrink-0">
                        {new Date(log.created_at).toLocaleString('en-IN')}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
