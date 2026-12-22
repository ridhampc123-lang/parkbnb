'use client';

import { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PaginationControls, paginateItems } from '@/components/ui/pagination-controls';
import {
  resolveDisputeAction,
  adminRespondToIssueAction,
} from '@/server/actions/admin-actions';
import { subscribePortalRealtimeEvents } from '@/lib/realtime/use-portal-sync';
import {
  LifeBuoy,
  CheckCircle2,
  AlertCircle,
  RotateCcw,
  Loader2,
  Search,
  Send,
  User,
  Building2,
  Car,
} from 'lucide-react';
import { SupportTicket } from '@/types/database';

export interface EnrichedAdminTicket extends SupportTicket {
  reporterName: string;
  reporterEmail?: string | null;
  reporterPhone?: string | null;
  reporterPublicId?: string | null;
  reporterRole?: string;
  bookingRef?: string | null;
  bookingTotal?: number | null;
  spaceId?: string | null;
  spaceTitle?: string | null;
  ownerId?: string | null;
  ownerName?: string | null;
  ownerPhone?: string | null;
}

export function DisputesClient({ initialTickets }: { initialTickets: EnrichedAdminTicket[] }) {
  const router = useRouter();
  const [tickets, setTickets] = useState<EnrichedAdminTicket[]>(initialTickets);
  const [filterStatus, setFilterStatus] = useState<'all' | 'open' | 'in_progress' | 'resolved'>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    setTickets(initialTickets);
  }, [initialTickets]);

  useEffect(() => {
    return subscribePortalRealtimeEvents(() => {
      router.refresh();
    }, ['dispute']);
  }, [router]);

  const filtered = tickets.filter((t) => {
    if (filterStatus !== 'all' && t.status !== filterStatus) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        (t.ticket_number || '').toLowerCase().includes(q) ||
        (t.subject || '').toLowerCase().includes(q) ||
        t.reporterName.toLowerCase().includes(q) ||
        (t.reporterEmail || '').toLowerCase().includes(q) ||
        (t.reporterPhone || '').includes(q) ||
        (t.bookingRef || '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  useEffect(() => {
    setPage(1);
  }, [filterStatus, search]);

  const paginatedTickets = useMemo(
    () => paginateItems(filtered, page, pageSize),
    [filtered, page, pageSize]
  );

  async function handleResolve(ticketId: string, resolution: 'refund_full' | 'reject') {
    setProcessingId(ticketId);
    setFeedback(null);

    const result = await resolveDisputeAction({
      ticketId,
      resolution,
      resolutionNotes:
        replyDrafts[ticketId]?.trim() ||
        (resolution === 'refund_full'
          ? 'Admin approved full refund due to premise access failure'
          : 'Dispute investigated and closed by Admin'),
    });

    if (result.success) {
      setTickets((prev) => prev.map((t) => (t.id === ticketId ? { ...t, status: 'resolved' } : t)));
      setFeedback({
        type: 'success',
        text:
          resolution === 'refund_full'
            ? 'Dispute resolved: 100% full refund initiated and booking reconciled in ledger.'
            : 'Issue closed without refund.',
      });
      router.refresh();
    } else {
      setFeedback({ type: 'error', text: result.error || 'Failed to process dispute.' });
    }
    setProcessingId(null);
  }

  async function handleReplyAndStatus(
    ticketId: string,
    nextStatus: 'in_progress' | 'resolved' | 'closed'
  ) {
    setProcessingId(`reply:${ticketId}`);
    setFeedback(null);
    const res = await adminRespondToIssueAction({
      ticketId,
      message: replyDrafts[ticketId] || '',
      nextStatus,
    });
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else if (res.ticket) {
      setTickets((prev) =>
        prev.map((t) => (t.id === ticketId ? { ...t, ...res.ticket! } : t))
      );
      setReplyDrafts((p) => ({ ...p, [ticketId]: '' }));
      setFeedback({ type: 'success', text: `Ticket ${res.ticket.ticket_number} updated (${nextStatus}) & user notified.` });
      router.refresh();
    }
    setProcessingId(null);
  }

  return (
    <div className="space-y-6 max-w-7xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <span className="text-[11px] font-mono text-purple-400 uppercase tracking-wider font-semibold">
            Customer &amp; Owner Issue Center
          </span>
          <h1 className="text-2xl font-black text-white mt-1">Issues, Support Tickets &amp; Dispute Arbitration</h1>
          <p className="text-xs text-slate-400 mt-1">
            Inspect full unmasked reporter identities, respond live to driver or owner issues, and arbitrate refunds.
          </p>
        </div>
        <div className="text-xs font-mono px-3 py-1.5 rounded-full bg-slate-900 border border-slate-800 text-slate-300">
          Open: {tickets.filter((t) => t.status === 'open' || t.status === 'in_progress').length} / Total: {tickets.length}
        </div>
      </div>

      {/* Filters */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search ticket #, customer name, email, phone, booking ref..."
            className="w-full pl-9 pr-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white"
          />
        </div>
        <div className="flex rounded-lg bg-slate-950 border border-slate-800 p-0.5 text-xs font-semibold gap-1">
          {(['all', 'open', 'in_progress', 'resolved'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setFilterStatus(st)}
              className={`px-3 py-1 rounded-md capitalize ${
                filterStatus === st ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              {st.replace('_', ' ')}
            </button>
          ))}
        </div>
      </div>

      {feedback && (
        <div
          className={`p-4 rounded-xl text-xs flex items-center gap-2 border ${
            feedback.type === 'success'
              ? 'bg-emerald-950/60 border-emerald-800 text-emerald-300'
              : 'bg-rose-950/60 border-rose-800 text-rose-300'
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{feedback.text}</span>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-12 text-center space-y-3">
          <div className="w-12 h-12 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <h2 className="text-base font-bold text-white">No Matching Issues</h2>
          <p className="text-xs text-slate-400 max-w-sm mx-auto">
            No support tickets or access disputes match your active filter.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {paginatedTickets.items.map((t) => (
            <div
              key={t.id}
              className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4 shadow-sm"
            >
              <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 border-b border-slate-800/80 pb-4">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-bold text-purple-300">{t.ticket_number}</span>
                    <span
                      className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                        t.status === 'open'
                          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                          : t.status === 'in_progress'
                            ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/30'
                            : 'bg-emerald-500/20 text-emerald-300'
                      }`}
                    >
                      {t.status}
                    </span>
                    <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300">
                      {t.priority}
                    </span>
                    <span className="text-[10px] text-slate-400">
                      {new Date(t.created_at).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <h3 className="text-base font-bold text-white">{t.subject}</h3>

                  {/* Full Unmasked Reporter + Linked Booking / Owner / Space */}
                  <div className="flex flex-wrap gap-3 text-xs text-slate-300 pt-1">
                    <Link
                      href={`/admin/users/${t.user_id}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 hover:border-cyan-500/50"
                    >
                      <User className="w-3.5 h-3.5 text-cyan-400" />
                      <span className="font-semibold text-white">{t.reporterName}</span>
                      <span
                        className={`text-[9px] font-bold uppercase px-1.5 py-0.5 rounded ${
                          t.reporterRole === 'provider'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-cyan-500/20 text-cyan-300'
                        }`}
                      >
                        {t.reporterRole === 'provider' ? 'Owner / Host' : 'Customer'}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400">
                        ({[t.reporterEmail, t.reporterPhone].filter(Boolean).join(' • ') || t.user_id.slice(0, 8)})
                      </span>
                    </Link>

                    {t.bookingRef && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 font-mono text-[11px] text-amber-300">
                        Booking: {t.bookingRef} {t.bookingTotal ? `(₹${Number(t.bookingTotal).toFixed(2)})` : ''}
                      </span>
                    )}

                    {t.spaceId && (
                      <Link
                        href={`/admin/listings/${t.spaceId}`}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 hover:border-purple-500/50 text-purple-300"
                      >
                        <Car className="w-3.5 h-3.5" />
                        <span>{t.spaceTitle || 'Inspect Space'}</span>
                      </Link>
                    )}

                    {t.ownerId && (
                      <Link
                        href={`/admin/hosts/${t.ownerId}`}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 hover:border-emerald-500/50 text-emerald-300"
                      >
                        <Building2 className="w-3.5 h-3.5" />
                        <span>Owner: {t.ownerName || t.ownerId.slice(0, 8)} {t.ownerPhone ? `(${t.ownerPhone})` : ''}</span>
                      </Link>
                    )}
                  </div>
                </div>

                {(t.status === 'open' || t.status === 'in_progress') && (
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {t.booking_id && (
                      <button
                        onClick={() => handleResolve(t.id, 'refund_full')}
                        disabled={processingId === t.id}
                        className="px-3.5 py-2 bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold rounded-xl shadow transition-colors flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {processingId === t.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <>
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Issue 100% Full Refund</span>
                          </>
                        )}
                      </button>
                    )}
                    <button
                      onClick={() => handleResolve(t.id, 'reject')}
                      disabled={processingId === t.id}
                      className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold rounded-xl transition-colors"
                    >
                      Close Case
                    </button>
                  </div>
                )}
              </div>

              {/* Conversation Thread */}
              {Array.isArray(t.messages) && t.messages.length > 0 && (
                <div className="bg-slate-950/70 p-3.5 rounded-xl border border-slate-800 space-y-2 text-xs">
                  {t.messages.map((m: any, i: number) => (
                    <div key={i} className="leading-relaxed">
                      <span className="font-bold text-cyan-300">{m.sender_name || m.sender_role || 'Reporter'}: </span>
                      <span className="text-slate-200">{m.body || m.message || JSON.stringify(m)}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Admin Reply & Status Controls */}
              <div className="flex flex-col sm:flex-row gap-2 text-xs">
                <input
                  type="text"
                  value={replyDrafts[t.id] || ''}
                  onChange={(e) => setReplyDrafts((p) => ({ ...p, [t.id]: e.target.value }))}
                  placeholder="Write an official admin reply (notifies user live via Realtime + FCM)..."
                  className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                />
                <button
                  type="button"
                  disabled={processingId === `reply:${t.id}`}
                  onClick={() => handleReplyAndStatus(t.id, 'in_progress')}
                  className="px-3.5 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white font-bold flex items-center justify-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Reply &amp; In Progress</span>
                </button>
                <button
                  type="button"
                  disabled={processingId === `reply:${t.id}`}
                  onClick={() => handleReplyAndStatus(t.id, 'resolved')}
                  className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold"
                >
                  Mark Resolved
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <PaginationControls
        currentPage={paginatedTickets.page}
        totalItems={paginatedTickets.totalItems}
        pageSize={paginatedTickets.pageSize}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
        itemLabel="tickets"
        tone="dark"
      />
    </div>
  );
}
