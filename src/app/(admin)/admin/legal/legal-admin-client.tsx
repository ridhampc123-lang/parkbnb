'use client';

import { useState, useMemo, useEffect } from 'react';
import { subscribePortalRealtimeEvents } from '@/lib/realtime/use-portal-sync';
import {
  Scale,
  Trash2,
  FileText,
  CheckCircle2,
  Building2,
  Mail,
  History,
  Search,
  Loader2,
  AlertTriangle,
  Play,
  XCircle,
  Clock,
  Plus,
  Send,
  Save,
  ShieldAlert,
} from 'lucide-react';
import {
  AccountDeletionAdminNote,
  AccountDeletionObligationsSnapshot,
  AccountDeletionRequest,
  ContactSubmission,
  DataRetentionRecord,
  DeletionRequestStatus,
  LegalAcceptance,
  LegalAuditLog,
  LegalBusinessSettings,
  LegalDocument,
  LegalDocumentType,
} from '@/types/database';
import {
  adminCreateLegalDocumentDraftAction,
  adminExecuteDeletionRequestAction,
  adminGetDeletionRequestDetailAction,
  adminGetLegalWorkspaceAction,
  adminPublishLegalDocumentAction,
  adminReviewDeletionRequestAction,
  adminUpdateContactSubmissionStatusAction,
  adminUpdateLegalBusinessSettingsAction,
  adminUpdateLegalDocumentDraftAction,
} from '@/server/actions/legal-actions';

interface LegalAdminClientProps {
  initialBusinessSettings: LegalBusinessSettings;
  initialDocuments: LegalDocument[];
  initialDeletionRequests: AccountDeletionRequest[];
  initialAcceptances: LegalAcceptance[];
  initialContactSubmissions: ContactSubmission[];
  initialRetentionRecords: DataRetentionRecord[];
  initialAuditLogs: LegalAuditLog[];
}

type AdminLegalTab =
  | 'deletions'
  | 'documents'
  | 'consents'
  | 'settings'
  | 'contacts'
  | 'audit';

export function LegalAdminClient({
  initialBusinessSettings,
  initialDocuments,
  initialDeletionRequests,
  initialAcceptances,
  initialContactSubmissions,
  initialRetentionRecords,
  initialAuditLogs,
}: LegalAdminClientProps) {
  const [activeTab, setActiveTab] = useState<AdminLegalTab>('deletions');
  const [businessSettings, setBusinessSettings] = useState(initialBusinessSettings);
  const [documents, setDocuments] = useState(initialDocuments);
  const [deletionRequests, setDeletionRequests] = useState(initialDeletionRequests);
  const [acceptances, setAcceptances] = useState(initialAcceptances);
  const [contacts, setContacts] = useState(initialContactSubmissions);
  const [retentionRecords, setRetentionRecords] = useState(initialRetentionRecords);
  const [auditLogs, setAuditLogs] = useState(initialAuditLogs);

  useEffect(() => {
    setBusinessSettings(initialBusinessSettings);
    setDocuments(initialDocuments);
    setDeletionRequests(initialDeletionRequests);
    setAcceptances(initialAcceptances);
    setContacts(initialContactSubmissions);
    setRetentionRecords(initialRetentionRecords);
    setAuditLogs(initialAuditLogs);
  }, [
    initialBusinessSettings,
    initialDocuments,
    initialDeletionRequests,
    initialAcceptances,
    initialContactSubmissions,
    initialRetentionRecords,
    initialAuditLogs,
  ]);

  useEffect(() => {
    return subscribePortalRealtimeEvents(() => {
      void refreshWorkspace();
    }, ['legal']);
  }, []);

  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Deletion Filters & Detail State
  const [roleFilter, setRoleFilter] = useState<'all' | 'customer' | 'provider'>('all');
  const [statusFilter, setStatusFilter] = useState<DeletionRequestStatus | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedReq, setSelectedReq] = useState<AccountDeletionRequest | null>(null);
  const [selectedLiveObligations, setSelectedLiveObligations] =
    useState<AccountDeletionObligationsSnapshot | null>(null);
  const [selectedNotes, setSelectedNotes] = useState<AccountDeletionAdminNote[]>([]);
  const [reviewRejectReason, setReviewRejectReason] = useState('');
  const [reviewRetentionReason, setReviewRetentionReason] = useState('');
  const [reviewInternalNote, setReviewInternalNote] = useState('');

  // Document Draft / Editor State
  const [docTypeFilter, setDocTypeFilter] = useState<LegalDocumentType | 'all'>('all');
  const [showNewDraft, setShowNewDraft] = useState(false);
  const [draftDocType, setDraftDocType] = useState<LegalDocumentType>('privacy_policy');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftVersion, setDraftVersion] = useState('');
  const [draftSummary, setDraftSummary] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [draftReconsent, setDraftReconsent] = useState(false);
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);

  // Consent Filters
  const [consentSearch, setConsentSearch] = useState('');
  const [consentContextFilter, setConsentContextFilter] = useState<string>('all');

  async function refreshWorkspace() {
    const res = await adminGetLegalWorkspaceAction();
    if ('success' in res && res.success) {
      setBusinessSettings(res.businessSettings);
      setDocuments(res.documents);
      setDeletionRequests(res.deletionRequests);
      setAcceptances(res.acceptances);
      setContacts(res.contactSubmissions);
      setRetentionRecords(res.retentionRecords);
      setAuditLogs(res.auditLogs);
    }
  }

  const filteredDeletions = useMemo(() => {
    return deletionRequests.filter((r) => {
      if (roleFilter !== 'all' && r.user_role !== roleFilter) return false;
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const match =
          r.request_reference.toLowerCase().includes(q) ||
          r.id.toLowerCase().includes(q) ||
          (r.user_public_ref || '').toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [deletionRequests, roleFilter, statusFilter, searchQuery]);

  const filteredAcceptances = useMemo(() => {
    return acceptances.filter((a) => {
      if (consentContextFilter !== 'all' && a.acceptance_context !== consentContextFilter) {
        return false;
      }
      if (consentSearch.trim()) {
        const q = consentSearch.trim().toLowerCase();
        return (
          (a.user_id || '').toLowerCase().includes(q) ||
          (a.user_public_ref || '').toLowerCase().includes(q) ||
          a.document_type.toLowerCase().includes(q) ||
          a.document_version.toLowerCase().includes(q) ||
          (a.related_booking_id || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [acceptances, consentContextFilter, consentSearch]);

  async function openDeletionDetail(req: AccountDeletionRequest) {
    setSelectedReq(req);
    setReviewRejectReason(req.rejection_reason || '');
    setReviewRetentionReason(req.retention_reason || '');
    setReviewInternalNote('');
    setBusy(true);
    const res = await adminGetDeletionRequestDetailAction(req.id);
    setBusy(false);
    if ('success' in res && res.success) {
      setSelectedReq(res.request);
      setSelectedLiveObligations(res.liveObligations as AccountDeletionObligationsSnapshot);
      setSelectedNotes(res.adminNotes || []);
    }
  }

  async function handleReviewDecision(decision: 'under_review' | 'approved' | 'rejected') {
    if (!selectedReq) return;
    setBusy(true);
    setToast(null);
    const res = await adminReviewDeletionRequestAction({
      requestId: selectedReq.id,
      decision,
      rejectionReason: decision === 'rejected' ? reviewRejectReason : undefined,
      retentionReason: reviewRetentionReason || undefined,
      internalNote: reviewInternalNote || undefined,
    });
    setBusy(false);
    if (res.error) {
      setToast({ type: 'error', text: res.error });
    } else if (res.request) {
      setToast({
        type: 'success',
        text: `Request ${res.request.request_reference} marked as ${decision.replace(/_/g, ' ')}.`,
      });
      await refreshWorkspace();
      await openDeletionDetail(res.request);
    }
  }

  async function handleExecuteDeletion() {
    if (!selectedReq) return;
    setBusy(true);
    setToast(null);
    const res = await adminExecuteDeletionRequestAction(selectedReq.id);
    setBusy(false);
    if (res.error) {
      setToast({ type: 'error', text: res.error });
      await refreshWorkspace();
    } else {
      setToast({
        type: 'success',
        text: `Deletion executed (${res.mode}) for ${selectedReq.request_reference}.`,
      });
      await refreshWorkspace();
      if (res.request) {
        setSelectedReq(res.request);
      }
    }
  }

  async function handleSaveBusinessSettings(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setToast(null);
    const res = await adminUpdateLegalBusinessSettingsAction(businessSettings);
    setBusy(false);
    if (res.error) {
      setToast({ type: 'error', text: res.error });
    } else if (res.settings) {
      setBusinessSettings(res.settings);
      setToast({ type: 'success', text: 'Legal & Grievance Officer configuration saved.' });
      await refreshWorkspace();
    }
  }

  async function handleSaveDraft(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setToast(null);
    const res = editingDraftId
      ? await adminUpdateLegalDocumentDraftAction({
          documentId: editingDraftId,
          title: draftTitle,
          summary: draftSummary,
          content: draftContent,
          requiresReconsent: draftReconsent,
        })
      : await adminCreateLegalDocumentDraftAction({
          documentType: draftDocType,
          title: draftTitle,
          version: draftVersion,
          summary: draftSummary,
          content: draftContent,
          requiresReconsent: draftReconsent,
        });
    setBusy(false);
    if (res.error) {
      setToast({ type: 'error', text: res.error });
    } else {
      setToast({
        type: 'success',
        text: editingDraftId ? 'Draft updated.' : 'New policy draft created.',
      });
      setShowNewDraft(false);
      setEditingDraftId(null);
      await refreshWorkspace();
    }
  }

  async function handlePublishDoc(docId: string) {
    setBusy(true);
    setToast(null);
    const res = await adminPublishLegalDocumentAction(docId);
    setBusy(false);
    if (res.error) {
      setToast({ type: 'error', text: res.error });
    } else {
      setToast({
        type: 'success',
        text: `Published ${res.document?.title} (${res.document?.version}). Previous active version archived.`,
      });
      await refreshWorkspace();
    }
  }

  const pendingDeletionsCount = deletionRequests.filter((r) =>
    ['pending', 'under_review', 'approved', 'processing'].includes(r.status)
  ).length;

  return (
    <div className="space-y-6 max-w-6xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <span className="text-[11px] font-mono text-purple-400 uppercase tracking-wider font-semibold">
            DPDP Act 2023 &amp; Marketplace Governance
          </span>
          <h1 className="text-2xl font-black text-white mt-1 flex items-center gap-2">
            <Scale className="w-6 h-6 text-cyan-400" />
            <span>Legal &amp; Compliance Console</span>
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Manage data deletion requests, policy versions, user consent records, retention tracking, and verified entity settings.
          </p>
        </div>
      </div>

      {toast && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
            toast.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          )}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-3 text-xs">
        {[
          {
            id: 'deletions',
            label: `Data Deletion Requests (${pendingDeletionsCount})`,
            icon: Trash2,
          },
          { id: 'documents', label: 'Legal Documents & Versions', icon: FileText },
          { id: 'consents', label: `Consent Records (${acceptances.length})`, icon: CheckCircle2 },
          { id: 'settings', label: 'Entity & Grievance Config', icon: Building2 },
          { id: 'contacts', label: `Contact Inbox (${contacts.length})`, icon: Mail },
          { id: 'audit', label: 'Retention & Audit Trail', icon: History },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id as AdminLegalTab)}
              className={`px-3.5 py-2 rounded-xl font-bold inline-flex items-center gap-1.5 transition-colors ${
                active
                  ? 'bg-purple-600/25 text-purple-200 border border-purple-500/40'
                  : 'bg-slate-900 text-slate-400 border border-slate-800 hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* ================================================================= */}
      {/* TAB 1: DATA DELETION REQUESTS                                     */}
      {/* ================================================================= */}
      {activeTab === 'deletions' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Request List */}
          <div className="lg:col-span-7 bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search DEL-... or PBN-..."
                  className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white text-xs"
                />
              </div>

              <select
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value as any)}
                className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white text-xs"
              >
                <option value="all">All Roles (Customer &amp; Owner)</option>
                <option value="customer">Customers Only</option>
                <option value="provider">Parking Owners Only</option>
              </select>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as any)}
                className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white text-xs"
              >
                <option value="all">All Statuses</option>
                <option value="pending">Pending</option>
                <option value="under_review">Under Review</option>
                <option value="approved">Approved</option>
                <option value="processing">Processing</option>
                <option value="completed">Completed</option>
                <option value="rejected">Rejected</option>
              </select>
            </div>

            {filteredDeletions.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400 border border-dashed border-slate-800 rounded-xl">
                No account deletion requests match your filters.
              </div>
            ) : (
              <div className="divide-y divide-slate-800 border border-slate-800 rounded-xl overflow-hidden bg-slate-950">
                {filteredDeletions.map((req) => (
                  <button
                    key={req.id}
                    type="button"
                    onClick={() => void openDeletionDetail(req)}
                    className={`w-full text-left p-4 hover:bg-slate-900/70 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                      selectedReq?.id === req.id ? 'bg-purple-950/30 border-l-2 border-l-purple-400' : ''
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-xs text-cyan-300">
                          {req.request_reference}
                        </span>
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-200 uppercase font-bold">
                          {req.user_role === 'provider' ? 'Owner' : 'Customer'}
                        </span>
                        {req.user_summary?.public_id && (
                          <span className="text-[10px] font-mono text-slate-400">
                            {req.user_summary.public_id}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400 line-clamp-1">{req.reason}</p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          req.status === 'completed'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : req.status === 'rejected'
                              ? 'bg-rose-500/20 text-rose-300'
                              : req.status === 'approved' || req.status === 'processing'
                                ? 'bg-blue-500/20 text-blue-300'
                                : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {req.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Detail & Execution Panel */}
          <div className="lg:col-span-5 bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
            {!selectedReq ? (
              <div className="p-8 text-center text-xs text-slate-400">
                Select a deletion request to inspect booking conflicts, pending payouts, retention rules, and review controls.
              </div>
            ) : (
              <div className="space-y-4 text-xs">
                <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-3">
                  <div>
                    <div className="font-mono font-bold text-cyan-300 text-sm">
                      {selectedReq.request_reference}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Role: <strong className="text-white">{selectedReq.user_role}</strong> • Ref:{' '}
                      <span className="font-mono">{selectedReq.user_public_ref || 'N/A'}</span>
                    </div>
                  </div>
                  <span className="px-2.5 py-1 rounded-full bg-slate-800 text-slate-200 font-bold uppercase text-[10px]">
                    {selectedReq.status.replace(/_/g, ' ')}
                  </span>
                </div>

                <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-1">
                  <div className="text-[10px] uppercase font-mono text-slate-500">User Reason</div>
                  <p className="text-slate-200">{selectedReq.reason}</p>
                  <div className="text-[10px] text-slate-500 pt-1">
                    Requested: {new Date(selectedReq.requested_at).toLocaleString('en-IN')}
                    {selectedReq.completed_at && (
                      <> • Completed: {new Date(selectedReq.completed_at).toLocaleString('en-IN')}</>
                    )}
                  </div>
                </div>

                {/* Live Obligations */}
                {selectedLiveObligations && (
                  <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
                    <div className="text-[10px] uppercase font-mono text-slate-500">
                      Live Pre-Deletion Conflict Check
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[11px]">
                      <div>Active Bookings: <strong className="text-white">{selectedLiveObligations.activeBookingsCount}</strong></div>
                      <div>Overdue: <strong className="text-white">{selectedLiveObligations.overdueBookingsCount}</strong></div>
                      <div>Open Cancellations: <strong className="text-white">{selectedLiveObligations.unresolvedCancellationsCount}</strong></div>
                      <div>Open Disputes: <strong className="text-white">{selectedLiveObligations.openDisputesCount}</strong></div>
                      <div>Active Listings: <strong className="text-white">{selectedLiveObligations.activeListingsCount}</strong></div>
                      <div>Owner Escrow: <strong className="text-white">₹{Number(selectedLiveObligations.outstandingOwnerPayoutInr || 0).toFixed(2)}</strong></div>
                    </div>

                    {selectedLiveObligations.hasBlockingObligations && (
                      <div className="p-2.5 rounded-lg bg-rose-950/60 border border-rose-800 text-rose-200 text-[11px]">
                        <strong className="block">Blocking Obligations:</strong>
                        <ul className="list-disc pl-4 mt-1 space-y-0.5">
                          {selectedLiveObligations.blockingReasons.map((b, idx) => (
                            <li key={idx}>{b}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}

                {/* Review Controls */}
                {!['completed', 'rejected'].includes(selectedReq.status) && (
                  <div className="space-y-3 pt-1">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                        Retention Reason (User-visible if retained)
                      </label>
                      <input
                        type="text"
                        value={reviewRetentionReason}
                        onChange={(e) => setReviewRetentionReason(e.target.value)}
                        placeholder="Statutory tax/payment retention reason..."
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                        Internal Admin Note (Admin-only, never exposed to user)
                      </label>
                      <input
                        type="text"
                        value={reviewInternalNote}
                        onChange={(e) => setReviewInternalNote(e.target.value)}
                        placeholder="Optional internal compliance verification note..."
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                        Rejection Reason (Required only if rejecting)
                      </label>
                      <input
                        type="text"
                        value={reviewRejectReason}
                        onChange={(e) => setReviewRejectReason(e.target.value)}
                        placeholder="Explain why deletion cannot proceed..."
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                      />
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {selectedReq.status === 'pending' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleReviewDecision('under_review')}
                          className="px-3 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-bold inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <Clock className="w-3.5 h-3.5" />
                          <span>Mark Under Review</span>
                        </button>
                      )}

                      {['pending', 'under_review'].includes(selectedReq.status) && (
                        <>
                          <button
                            type="button"
                            disabled={busy || Boolean(selectedLiveObligations?.hasBlockingObligations)}
                            onClick={() => void handleReviewDecision('approved')}
                            className="px-3 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white font-bold inline-flex items-center gap-1 disabled:opacity-40"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Approve</span>
                          </button>

                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleReviewDecision('rejected')}
                            className="px-3 py-2 rounded-xl bg-rose-700 hover:bg-rose-600 text-white font-bold inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>Reject</span>
                          </button>
                        </>
                      )}

                      {['approved', 'processing'].includes(selectedReq.status) && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleExecuteDeletion()}
                          className="w-full px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                        >
                          {busy ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Play className="w-4 h-4" />
                          )}
                          <span>
                            {selectedReq.status === 'processing'
                              ? 'Retry Safe Deletion Processing'
                              : 'Execute Approved Deletion & Anonymization'}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {selectedNotes.length > 0 && (
                  <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-1.5">
                    <div className="text-[10px] uppercase font-mono text-slate-500">
                      Protected Admin Notes
                    </div>
                    {selectedNotes.map((n) => (
                      <div key={n.id} className="text-[11px] text-slate-300 border-t border-slate-800 pt-1">
                        {n.note}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: LEGAL DOCUMENTS & VERSION MANAGEMENT                       */}
      {/* ================================================================= */}
      {activeTab === 'documents' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <select
              value={docTypeFilter}
              onChange={(e) => setDocTypeFilter(e.target.value as any)}
              className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white text-xs"
            >
              <option value="all">All Policy Types</option>
              <option value="privacy_policy">Privacy Policy</option>
              <option value="terms_and_conditions">Terms &amp; Conditions</option>
              <option value="cancellation_refund">Cancellation &amp; Refund</option>
              <option value="data_deletion">Data Deletion Policy</option>
              <option value="contact">Contact Us</option>
              <option value="about">About Us</option>
            </select>

            <button
              type="button"
              onClick={() => {
                setEditingDraftId(null);
                setDraftDocType('privacy_policy');
                setDraftTitle('');
                setDraftVersion('');
                setDraftSummary('');
                setDraftContent('');
                setDraftReconsent(false);
                setShowNewDraft(true);
              }}
              className="px-4 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              <span>New Policy Draft Version</span>
            </button>
          </div>

          {showNewDraft && (
            <form
              onSubmit={handleSaveDraft}
              className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4 text-xs"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-white">
                  {editingDraftId ? 'Edit Legal Document Draft' : 'Create New Legal Document Draft'}
                </h2>
                <button
                  type="button"
                  onClick={() => setShowNewDraft(false)}
                  className="text-slate-400 hover:text-white"
                >
                  Cancel
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-slate-300 font-semibold mb-1">Document Type</label>
                  <select
                    value={draftDocType}
                    disabled={Boolean(editingDraftId)}
                    onChange={(e) => setDraftDocType(e.target.value as LegalDocumentType)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  >
                    <option value="privacy_policy">Privacy Policy</option>
                    <option value="terms_and_conditions">Terms &amp; Conditions</option>
                    <option value="cancellation_refund">Cancellation &amp; Refund Policy</option>
                    <option value="data_deletion">Data Deletion Policy</option>
                    <option value="contact">Contact Us</option>
                    <option value="about">About Us</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-300 font-semibold mb-1">Title</label>
                  <input
                    type="text"
                    required
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    placeholder="e.g. Privacy Policy"
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>

                <div>
                  <label className="block text-slate-300 font-semibold mb-1">Version Tag</label>
                  <input
                    type="text"
                    required
                    disabled={Boolean(editingDraftId)}
                    value={draftVersion}
                    onChange={(e) => setDraftVersion(e.target.value)}
                    placeholder="e.g. v2.1.0"
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1">Summary</label>
                <input
                  type="text"
                  value={draftSummary}
                  onChange={(e) => setDraftSummary(e.target.value)}
                  placeholder="Concise summary of this policy version"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                />
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1">
                  Content (Markdown headings `## Section` supported)
                </label>
                <textarea
                  rows={10}
                  required
                  value={draftContent}
                  onChange={(e) => setDraftContent(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                />
              </div>

              <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draftReconsent}
                  onChange={(e) => setDraftReconsent(e.target.checked)}
                />
                <span>Require renewed user acceptance upon next login/portal visit</span>
              </label>

              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold inline-flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Save Draft</span>
              </button>
            </form>
          )}

          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="divide-y divide-slate-800">
              {documents
                .filter((d) => docTypeFilter === 'all' || d.document_type === docTypeFilter)
                .map((doc) => (
                  <div
                    key={doc.id}
                    className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-white">{doc.title}</span>
                        <span className="font-mono px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-cyan-300">
                          {doc.version}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            doc.status === 'published'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : doc.status === 'draft'
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {doc.status}
                        </span>
                        {doc.requires_reconsent && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] bg-purple-500/20 text-purple-300">
                            Re-consent Flagged
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Type: {doc.document_type} • Route: /{doc.slug}
                        {doc.published_at && (
                          <> • Published: {new Date(doc.published_at).toLocaleDateString('en-IN')}</>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {doc.status === 'draft' && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingDraftId(doc.id);
                              setDraftDocType(doc.document_type);
                              setDraftTitle(doc.title);
                              setDraftVersion(doc.version);
                              setDraftSummary(doc.summary || '');
                              setDraftContent(doc.content);
                              setDraftReconsent(doc.requires_reconsent);
                              setShowNewDraft(true);
                            }}
                            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold"
                          >
                            Edit Draft
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handlePublishDoc(doc.id)}
                            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold inline-flex items-center gap-1"
                          >
                            <Send className="w-3 h-3" />
                            <span>Publish</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: CONSENT RECORDS                                            */}
      {/* ================================================================= */}
      {activeTab === 'consents' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <input
              type="text"
              value={consentSearch}
              onChange={(e) => setConsentSearch(e.target.value)}
              placeholder="Search user ID, PBN ref, booking ID, version..."
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
            />
            <select
              value={consentContextFilter}
              onChange={(e) => setConsentContextFilter(e.target.value)}
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
            >
              <option value="all">All Acceptance Contexts</option>
              <option value="registration">Registration</option>
              <option value="checkout">Checkout</option>
              <option value="owner_listing">Owner Listing</option>
              <option value="policy_update">Policy Update</option>
            </select>
          </div>

          <div className="divide-y divide-slate-800 border border-slate-800 rounded-xl bg-slate-950 overflow-hidden text-xs">
            {filteredAcceptances.length === 0 ? (
              <div className="p-6 text-center text-slate-400">No consent records found.</div>
            ) : (
              filteredAcceptances.map((a) => (
                <div key={a.id} className="p-3.5 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-white capitalize">
                      {a.document_type.replace(/_/g, ' ')}
                    </span>
                    <span className="ml-2 font-mono text-cyan-300">{a.document_version}</span>
                    <span className="ml-2 text-slate-400 capitalize">
                      • {a.acceptance_context.replace(/_/g, ' ')}
                    </span>
                    <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                      User: {a.user_public_ref || a.user_id || 'N/A'}
                      {a.related_booking_id && <> • Booking: {a.related_booking_id}</>}
                    </div>
                  </div>
                  <span className="text-[11px] font-mono text-slate-400">
                    {new Date(a.accepted_at).toLocaleString('en-IN')}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 4: BUSINESS ENTITY & GRIEVANCE OFFICER CONFIGURATION          */}
      {/* ================================================================= */}
      {activeTab === 'settings' && (
        <form
          onSubmit={handleSaveBusinessSettings}
          className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-5 text-xs"
        >
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
            <span>
              Leave any unverified field blank rather than entering placeholder data. Blank fields
              automatically display as pending administrator configuration on public policy pages.
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-slate-300 font-semibold mb-1">Brand Name</label>
              <input
                type="text"
                value={businessSettings.brand_name}
                onChange={(e) =>
                  setBusinessSettings({ ...businessSettings, brand_name: e.target.value })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">
                Registered Legal Entity Name
              </label>
              <input
                type="text"
                value={businessSettings.legal_entity_name || ''}
                onChange={(e) =>
                  setBusinessSettings({ ...businessSettings, legal_entity_name: e.target.value })
                }
                placeholder="Official registered company / proprietor name"
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">CIN / Registration No.</label>
              <input
                type="text"
                value={businessSettings.company_registration_cin || ''}
                onChange={(e) =>
                  setBusinessSettings({
                    ...businessSettings,
                    company_registration_cin: e.target.value,
                  })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">GSTIN</label>
              <input
                type="text"
                value={businessSettings.gstin || ''}
                onChange={(e) =>
                  setBusinessSettings({ ...businessSettings, gstin: e.target.value })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-slate-300 font-semibold mb-1">
                Registered Business Address
              </label>
              <input
                type="text"
                value={businessSettings.registered_address || ''}
                onChange={(e) =>
                  setBusinessSettings({ ...businessSettings, registered_address: e.target.value })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">Verified Support Email</label>
              <input
                type="email"
                value={businessSettings.support_email || ''}
                onChange={(e) =>
                  setBusinessSettings({ ...businessSettings, support_email: e.target.value })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">Verified Support Phone</label>
              <input
                type="text"
                value={businessSettings.support_phone || ''}
                onChange={(e) =>
                  setBusinessSettings({ ...businessSettings, support_phone: e.target.value })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">Privacy Contact Email</label>
              <input
                type="email"
                value={businessSettings.privacy_email || ''}
                onChange={(e) =>
                  setBusinessSettings({ ...businessSettings, privacy_email: e.target.value })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">Grievance Officer Name</label>
              <input
                type="text"
                value={businessSettings.grievance_officer_name || ''}
                onChange={(e) =>
                  setBusinessSettings({
                    ...businessSettings,
                    grievance_officer_name: e.target.value,
                  })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">
                Grievance Officer Designation
              </label>
              <input
                type="text"
                value={businessSettings.grievance_officer_designation || ''}
                onChange={(e) =>
                  setBusinessSettings({
                    ...businessSettings,
                    grievance_officer_designation: e.target.value,
                  })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">
                Grievance Officer Email
              </label>
              <input
                type="email"
                value={businessSettings.grievance_officer_email || ''}
                onChange={(e) =>
                  setBusinessSettings({
                    ...businessSettings,
                    grievance_officer_email: e.target.value,
                  })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">
                Grievance Officer Phone
              </label>
              <input
                type="text"
                value={businessSettings.grievance_officer_phone || ''}
                onChange={(e) =>
                  setBusinessSettings({
                    ...businessSettings,
                    grievance_officer_phone: e.target.value,
                  })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">
                Governing Jurisdiction
              </label>
              <input
                type="text"
                value={businessSettings.governing_jurisdiction}
                onChange={(e) =>
                  setBusinessSettings({
                    ...businessSettings,
                    governing_jurisdiction: e.target.value,
                  })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="px-5 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white font-bold inline-flex items-center gap-2 disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            <span>Save Legal Configuration</span>
          </button>
        </form>
      )}

      {/* ================================================================= */}
      {/* TAB 5: CONTACT & GRIEVANCE SUBMISSIONS                            */}
      {/* ================================================================= */}
      {activeTab === 'contacts' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3 text-xs">
          {contacts.length === 0 ? (
            <div className="p-6 text-center text-slate-400">No contact or grievance submissions yet.</div>
          ) : (
            <div className="divide-y divide-slate-800 border border-slate-800 rounded-xl bg-slate-950 overflow-hidden">
              {contacts.map((c) => (
                <div key={c.id} className="p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-cyan-300">{c.reference_number}</span>
                      <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 uppercase text-[10px]">
                        {c.category.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <select
                      value={c.status}
                      onChange={async (e) => {
                        await adminUpdateContactSubmissionStatusAction({
                          submissionId: c.id,
                          status: e.target.value as any,
                        });
                        await refreshWorkspace();
                      }}
                      className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-white text-[11px]"
                    >
                      <option value="new">New</option>
                      <option value="in_progress">In Progress</option>
                      <option value="resolved">Resolved</option>
                      <option value="closed">Closed</option>
                    </select>
                  </div>
                  <div className="font-bold text-white">{c.subject}</div>
                  <p className="text-slate-300">{c.message}</p>
                  <div className="text-[11px] text-slate-500">
                    From: {c.name} ({c.email}) • {new Date(c.created_at).toLocaleString('en-IN')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 6: DATA RETENTION & IMMUTABLE AUDIT TRAIL                     */}
      {/* ================================================================= */}
      {activeTab === 'audit' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-white">Statutory Data Retention Records</h2>
            {retentionRecords.length === 0 ? (
              <p className="text-slate-400">No retention records logged yet.</p>
            ) : (
              <div className="divide-y divide-slate-800 border border-slate-800 rounded-xl bg-slate-950">
                {retentionRecords.map((r) => (
                  <div key={r.id} className="p-3 space-y-1">
                    <div className="flex justify-between font-mono">
                      <span className="text-cyan-300">{r.subject_ref}</span>
                      <span className="text-slate-400 uppercase">{r.data_category}</span>
                    </div>
                    <p className="text-slate-300 text-[11px]">{r.legal_basis}</p>
                    <div className="text-[10px] text-slate-500">
                      Review Date: {new Date(r.retention_review_date).toLocaleDateString('en-IN')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-white">Immutable Legal Compliance Audit Trail</h2>
            {auditLogs.length === 0 ? (
              <p className="text-slate-400">No legal compliance audit events logged yet.</p>
            ) : (
              <div className="divide-y divide-slate-800 border border-slate-800 rounded-xl bg-slate-950 max-h-[520px] overflow-y-auto">
                {auditLogs.map((log) => (
                  <div key={log.id} className="p-3 space-y-1">
                    <div className="flex justify-between">
                      <span className="font-mono font-bold text-purple-300">{log.action}</span>
                      <span className="text-[10px] font-mono text-slate-500">
                        {new Date(log.created_at).toLocaleString('en-IN')}
                      </span>
                    </div>
                    <p className="text-slate-300 text-[11px]">{log.details}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
