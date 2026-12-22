'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Send,
  Loader2,
  Lock,
  CheckCheck,
  Check,
  AlertCircle,
  MessageSquare,
  ShieldCheck,
} from 'lucide-react';
import { BookingMessage } from '@/types/database';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import {
  createUniqueRealtimeChannel,
  removeRealtimeChannelSafely,
} from '@/lib/supabase/realtime-channel';
import { subscribePortalRealtimeEvents } from '@/lib/realtime/use-portal-sync';

interface BookingChatPanelProps {
  bookingId: string;
  currentUserId: string;
  currentUserRole: 'customer' | 'provider' | 'admin';
  counterpartName: string;
  counterpartPublicId?: string | null;
  spaceTitle?: string;
  spaceIdentifier?: string;
  bookingReference?: string;
  initialMessages?: BookingMessage[];
  canSend?: boolean;
  onMessagesChange?: (messages: BookingMessage[]) => void;
  compact?: boolean;
}

export function BookingChatPanel({
  bookingId,
  currentUserId,
  currentUserRole,
  counterpartName,
  counterpartPublicId,
  spaceTitle,
  spaceIdentifier,
  bookingReference,
  initialMessages,
  canSend = true,
  onMessagesChange,
  compact = false,
}: BookingChatPanelProps) {
  const [messages, setMessages] = useState<BookingMessage[]>(initialMessages || []);
  const [effectiveCanSend, setEffectiveCanSend] = useState<boolean>(canSend);
  const [loading, setLoading] = useState(!initialMessages);
  const [sending, setSending] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const onMessagesChangeRef = useRef(onMessagesChange);
  const hadInitialMessagesRef = useRef(Boolean(initialMessages));

  useEffect(() => {
    setEffectiveCanSend(canSend);
  }, [canSend]);

  useEffect(() => {
    onMessagesChangeRef.current = onMessagesChange;
  }, [onMessagesChange]);

  const fetchThread = useCallback(
    async (silent = false) => {
      if (!bookingId) return;
      if (!silent) setLoading(true);
      try {
        const res = await fetch(
          `/api/messages?bookingId=${encodeURIComponent(bookingId)}&markRead=true`,
          { cache: 'no-store' }
        );
        const data = await res.json();
        if (res.ok && data.success) {
          const list = Array.isArray(data.messages) ? (data.messages as BookingMessage[]) : [];
          setMessages(list);
          if (typeof data.canSend === 'boolean') {
            setEffectiveCanSend(data.canSend);
          }
          setError(null);
          onMessagesChangeRef.current?.(list);
        } else if (!silent) {
          setError(data.error || 'Unable to load conversation.');
        }
      } catch {
        if (!silent) {
          setError('Network error loading messages.');
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [bookingId]
  );

  useEffect(() => {
    void fetchThread(hadInitialMessagesRef.current);
  }, [bookingId, fetchThread]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages.length]);

  // Layer 1: Portal SSE instant sync
  useEffect(() => {
    return subscribePortalRealtimeEvents(
      (evt) => {
        if (evt.bookingId && evt.bookingId !== bookingId) return;
        void fetchThread(true);
      },
      ['message']
    );
  }, [bookingId, fetchThread]);

  // Layer 2: Supabase Realtime PostgreSQL Changes sync (unique channel per mount)
  useEffect(() => {
    if (!bookingId) return;
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;

    let channel: ReturnType<typeof createUniqueRealtimeChannel> | null = null;
    try {
      channel = createUniqueRealtimeChannel(supabase, `booking-chat-${bookingId}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'booking_messages',
            filter: `booking_id=eq.${bookingId}`,
          },
          () => {
            void fetchThread(true);
          }
        )
        .subscribe();
    } catch {
      // SSE fallback stays active
    }

    return () => {
      removeRealtimeChannelSafely(supabase, channel);
    };
  }, [bookingId, fetchThread]);

  async function handleSend(textOverride?: string) {
    const body = (textOverride ?? draft).trim();
    if (!body || sending || !effectiveCanSend) return;

    setSending(true);
    setError(null);

    try {
      const res = await fetch('/api/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookingId, body }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || 'Failed to send message.');
        setSending(false);
        return;
      }

      if (!textOverride) {
        setDraft('');
      }
      if (data.message) {
        const sentMessage = data.message as BookingMessage;
        let nextMessages: BookingMessage[] | null = null;
        setMessages((prev) => {
          if (prev.some((m) => m.id === sentMessage.id)) return prev;
          nextMessages = [...prev, sentMessage];
          return nextMessages;
        });
        if (nextMessages) {
          onMessagesChangeRef.current?.(nextMessages);
        }
      }
    } catch {
      setError('Unable to send message right now. Please try again.');
    } finally {
      setSending(false);
    }
  }

  const quickReplies =
    currentUserRole === 'provider'
      ? [
          'Gate is open for your arrival.',
          'Please park inside your assigned bay.',
          'Feel free to message if you need directions.',
        ]
      : [
          'Hi! Arriving in 10 minutes.',
          'Could you share gate entry help?',
          'Parked safely in the bay. Thank you!',
        ];

  return (
    <div
      className={`flex flex-col bg-surface border border-border rounded-card overflow-hidden ${
        compact ? 'h-[430px]' : 'h-[560px] sm:h-[620px]'
      }`}
    >
      {/* Conversation Header */}
      <div className="px-4 py-3 border-b border-border bg-surface-muted/50 flex items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-bold text-sm text-foreground truncate">{counterpartName}</span>
            {counterpartPublicId && (
              <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200">
                {counterpartPublicId}
              </span>
            )}
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
              <ShieldCheck className="w-3 h-3" /> Verified Booking Chat
            </span>
          </div>
          {(spaceTitle || bookingReference) && (
            <div className="text-[11px] text-muted-foreground truncate mt-0.5">
              {spaceTitle || 'Parking Space'}
              {spaceIdentifier ? ` • Slot ${spaceIdentifier}` : ''}
              {bookingReference ? ` • ${bookingReference}` : ''}
            </div>
          )}
        </div>
      </div>

      {/* Messages Feed */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-background/40">
        {loading ? (
          <div className="h-full flex items-center justify-center text-xs text-muted-foreground gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-primary" />
            <span>Loading conversation...</span>
          </div>
        ) : messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-6 space-y-2">
            <div className="w-11 h-11 rounded-full bg-primary-soft text-primary flex items-center justify-center">
              <MessageSquare className="w-5 h-5" />
            </div>
            <p className="text-xs font-bold text-foreground">Start chatting about this booking</p>
            <p className="text-[11px] text-muted-foreground max-w-xs">
              Coordinate gate entry, arrival timing, or parking slot guidance directly without sharing personal phone numbers.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const isMine = msg.sender_id === currentUserId;
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[85%] sm:max-w-[75%] rounded-2xl px-3.5 py-2.5 text-xs shadow-xs ${
                    isMine
                      ? 'bg-primary text-white rounded-br-sm'
                      : 'bg-surface border border-border text-foreground rounded-bl-sm'
                  }`}
                >
                  <p className="whitespace-pre-wrap break-words leading-relaxed">{msg.body}</p>
                  <div
                    className={`mt-1 flex items-center justify-end gap-1 text-[10px] ${
                      isMine ? 'text-emerald-100/90' : 'text-muted-foreground'
                    }`}
                  >
                    <span>
                      {new Date(msg.created_at).toLocaleTimeString('en-IN', {
                        hour: '2-digit',
                        minute: '2-digit',
                        timeZone: 'Asia/Kolkata',
                      })}
                    </span>
                    {isMine &&
                      (msg.is_read ? (
                        <CheckCheck className="w-3 h-3 text-emerald-200" />
                      ) : (
                        <Check className="w-3 h-3 text-emerald-100/70" />
                      ))}
                  </div>
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {/* Quick Suggestions + Error + Composer */}
      <div className="border-t border-border bg-surface p-3 space-y-2.5 shrink-0">
        {error && (
          <div className="p-2.5 bg-red-50 border border-red-200 text-red-800 rounded-control text-[11px] flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 text-red-600" />
            <span>{error}</span>
          </div>
        )}

        {effectiveCanSend && messages.length === 0 && (
          <div className="flex flex-wrap gap-1.5">
            {quickReplies.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => void handleSend(q)}
                disabled={sending}
                className="text-[11px] px-2.5 py-1 rounded-full bg-surface-muted hover:bg-primary-soft text-foreground hover:text-primary border border-border transition-colors"
              >
                {q}
              </button>
            ))}
          </div>
        )}

        {effectiveCanSend ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSend();
            }}
            className="flex items-end gap-2"
          >
            <textarea
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="Write a message..."
              maxLength={1500}
              className="flex-1 resize-none rounded-control bg-surface-muted border border-border px-3 py-2 text-xs text-foreground focus:outline-none focus:border-primary min-h-[38px] max-h-24"
            />
            <button
              type="submit"
              disabled={sending || !draft.trim()}
              className="px-4 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shadow-xs flex items-center gap-1.5 disabled:opacity-50 min-h-[38px] shrink-0"
            >
              {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>Send</span>
            </button>
          </form>
        ) : (
          <div className="p-2.5 bg-surface-muted border border-border rounded-control text-[11px] text-muted-foreground flex items-center gap-2">
            <Lock className="w-3.5 h-3.5 shrink-0" />
            <span>This booking is closed. Message history is read-only.</span>
          </div>
        )}
      </div>
    </div>
  );
}
