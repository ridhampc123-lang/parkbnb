'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { createSupportTicketAction } from '@/server/actions/support-actions';
import { subscribePortalRealtimeEvents } from '@/lib/realtime/use-portal-sync';
import { LifeBuoy, AlertCircle, CheckCircle2, Loader2, Plus, HelpCircle } from 'lucide-react';
import { SupportTicket } from '@/types/database';

export function SupportClient({ initialTickets }: { initialTickets: SupportTicket[] }) {
  const router = useRouter();
  const [tickets, setTickets] = useState<SupportTicket[]>(initialTickets);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    setTickets(initialTickets);
  }, [initialTickets]);

  useEffect(() => {
    return subscribePortalRealtimeEvents(() => {
      router.refresh();
    }, ['dispute']);
  }, [router]);

  async function handleCreateTicket(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setLoading(true);

    const formData = new FormData(e.currentTarget);
    const result = await createSupportTicketAction(formData);

    if (result.error) {
      setError(result.error);
      setLoading(false);
    } else if (result.success && result.ticket) {
      setTickets(prev => [result.ticket, ...prev]);
      setSuccess(`Support ticket #${result.ticket.ticket_number} created successfully.`);
      setLoading(false);
      (e.target as HTMLFormElement).reset();
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-foreground">Driver Support & Dispute Center</h2>
        <p className="text-xs text-muted-foreground">Report premise access problems, vehicle compatibility issues, or refund questions.</p>
      </div>

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 text-danger rounded-control text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-control text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{success}</span>
        </div>
      )}

      {/* Ticket Creation Form */}
      <div className="bg-surface rounded-card p-6 border border-border shadow-xs space-y-4">
        <h3 className="text-xs font-bold uppercase tracking-wider text-primary">Open New Support Ticket</h3>
        <form onSubmit={handleCreateTicket} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-[11px] font-semibold text-foreground mb-1">Issue Category</label>
              <select
                name="category"
                className="w-full px-3 py-2 text-xs bg-surface-muted border border-border rounded-control focus:outline-none focus:border-primary text-foreground"
              >
                <option value="access_denied">Could not access parking / Gate refused</option>
                <option value="space_occupied">Space already occupied by another vehicle</option>
                <option value="listing_mismatch">Listing info inaccurate / Height mismatch</option>
                <option value="refund_inquiry">Cancellation / Refund inquiry</option>
                <option value="general">General Support</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-foreground mb-1">Priority</label>
              <select
                name="priority"
                className="w-full px-3 py-2 text-xs bg-surface-muted border border-border rounded-control focus:outline-none focus:border-primary text-foreground"
              >
                <option value="urgent">Urgent (Currently at location)</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-foreground mb-1">Subject</label>
            <input
              type="text"
              name="subject"
              required
              placeholder="e.g. Security guard at Prahlad Nagar Hub did not recognize booking"
              className="w-full px-3 py-2 text-xs bg-surface-muted border border-border rounded-control focus:outline-none focus:border-primary text-foreground"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-foreground mb-1">Detailed Description</label>
            <textarea
              name="description"
              rows={3}
              required
              placeholder="Provide exact details, booking reference, and vehicle info to expedite resolution..."
              className="w-full px-3 py-2 text-xs bg-surface-muted border border-border rounded-control focus:outline-none focus:border-primary text-foreground"
            ></textarea>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={loading}
              className="px-5 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shadow-xs transition-colors flex items-center gap-1.5 disabled:opacity-60"
            >
              {loading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <>
                  <Plus className="w-3.5 h-3.5" />
                  <span>Submit Ticket</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>

      {/* Ticket List */}
      <div className="bg-surface rounded-card p-6 border border-border shadow-xs space-y-4">
        <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">Your Support History ({tickets.length})</h3>
        {tickets.length === 0 ? (
          <div className="text-xs text-muted-foreground py-8 text-center">
            You do not have any open tickets or dispute inquiries.
          </div>
        ) : (
          <div className="divide-y divide-border">
            {tickets.map((t) => (
              <div key={t.id} className="py-3.5 space-y-2 text-xs">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="font-bold text-foreground">{t.subject}</div>
                    <div className="text-muted-foreground text-[11px] mt-0.5">
                      Ticket: <span className="font-mono">{t.ticket_number}</span> • Category: {t.category.replace(/_/g, ' ')} • Priority: <span className="uppercase">{t.priority}</span>
                    </div>
                  </div>
                  <span className={`shrink-0 text-[10px] font-bold uppercase px-2.5 py-1 rounded-full ${
                    t.status === 'resolved' || t.status === 'closed'
                      ? 'bg-emerald-50 text-emerald-700'
                      : t.status === 'in_progress'
                        ? 'bg-blue-50 text-blue-700'
                        : 'bg-amber-50 text-amber-700'
                  }`}>
                    {t.status.replace(/_/g, ' ')}
                  </span>
                </div>

                {Array.isArray(t.messages) && t.messages.length > 0 && (
                  <div className="p-2.5 rounded-control bg-surface-muted border border-border space-y-1.5 text-[11px]">
                    {t.messages.map((m: any, idx: number) => (
                      <div key={m.id || idx} className="leading-relaxed">
                        <span className="font-bold text-foreground">
                          {m.sender_name || (m.sender_role === 'admin' || m.sender_role === 'support' ? 'ParkBnB Support' : 'You')}:{' '}
                        </span>
                        <span className="text-muted-foreground">{m.body || m.message}</span>
                      </div>
                    ))}
                  </div>
                )}

                {t.internal_notes && (
                  <div className="p-2.5 rounded-control bg-primary/5 border border-primary/20 text-[11px] text-foreground">
                    <span className="font-bold text-primary">Support Update: </span>
                    <span>{t.internal_notes}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

