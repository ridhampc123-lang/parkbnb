'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import Link from 'next/link';
import {
  MessageSquare,
  Search,
  Lock,
  ArrowLeft,
  Calendar,
  ExternalLink,
  ShieldCheck,
} from 'lucide-react';
import { BookingMessage, MessagingConversationView } from '@/types/database';
import { BookingChatPanel } from './booking-chat-panel';
import { subscribePortalRealtimeEvents } from '@/lib/realtime/use-portal-sync';

interface MessagesInboxClientProps {
  portalRole: 'customer' | 'provider';
  currentUserId: string;
  initialConversations: MessagingConversationView[];
  initialBookingId?: string | null;
  initialMessages?: BookingMessage[];
}

export function MessagesInboxClient({
  portalRole,
  currentUserId,
  initialConversations,
  initialBookingId,
  initialMessages,
}: MessagesInboxClientProps) {
  const [conversations, setConversations] = useState<MessagingConversationView[]>(initialConversations);
  const [selectedBookingId, setSelectedBookingId] = useState<string | null>(
    initialBookingId || initialConversations[0]?.booking_id || null
  );
  const [mobileShowChat, setMobileShowChat] = useState(Boolean(initialBookingId));
  const [searchQuery, setSearchQuery] = useState('');

  const refreshConversations = useCallback(async () => {
    try {
      const res = await fetch('/api/messages', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data.success && Array.isArray(data.conversations)) {
        setConversations(data.conversations);
      }
    } catch {
      // Non-blocking
    }
  }, []);

  useEffect(() => {
    return subscribePortalRealtimeEvents(() => {
      void refreshConversations();
    }, ['message', 'booking']);
  }, [refreshConversations]);

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter(
      (c) =>
        c.space_title.toLowerCase().includes(q) ||
        c.counterpart_name.toLowerCase().includes(q) ||
        (c.counterpart_public_id || '').toLowerCase().includes(q) ||
        c.booking_reference.toLowerCase().includes(q) ||
        c.space_identifier.toLowerCase().includes(q)
    );
  }, [conversations, searchQuery]);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.booking_id === selectedBookingId) || null,
    [conversations, selectedBookingId]
  );

  const isHost = portalRole === 'provider';

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-foreground flex items-center gap-2">
            <MessageSquare className="w-5 h-5 text-primary" />
            <span>{isHost ? 'Driver Messages' : 'Host Messages'}</span>
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            {isHost
              ? 'Communicate directly with verified customers who have booked your parking bays.'
              : 'Direct chat with parking owners for your confirmed and active space bookings.'}
          </p>
        </div>

        <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-3 py-1.5 rounded-control bg-emerald-50 text-emerald-800 border border-emerald-200 w-fit">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
          <span>Booking-Gated &amp; Privacy Protected</span>
        </div>
      </div>

      {conversations.length === 0 ? (
        <div className="bg-surface rounded-card border border-border p-10 text-center space-y-4">
          <div className="w-14 h-14 rounded-full bg-surface-muted text-muted-foreground flex items-center justify-center mx-auto border border-border">
            <Lock className="w-6 h-6" />
          </div>
          <div className="space-y-1.5 max-w-md mx-auto">
            <h2 className="text-base font-bold text-foreground">
              {isHost ? 'No booked customer conversations yet' : 'Book a parking space to message the host'}
            </h2>
            <p className="text-xs text-muted-foreground">
              {isHost
                ? 'Whenever a customer completes a booking for one of your spaces, their direct message thread opens here automatically.'
                : 'Direct owner messaging unlocks automatically once you log in and confirm a booking for a parking space.'}
            </p>
          </div>
          <Link
            href={isHost ? '/host/bookings' : '/search'}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shadow-xs"
          >
            <span>{isHost ? 'View Booking Manifest' : 'Find & Book Parking'}</span>
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Conversation List Pane */}
          <div
            className={`lg:col-span-4 bg-surface border border-border rounded-card overflow-hidden flex flex-col max-h-[620px] ${
              mobileShowChat ? 'hidden lg:flex' : 'flex'
            }`}
          >
            <div className="p-3 border-b border-border bg-surface-muted/40">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search space, ID, or reference..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-surface border border-border rounded-control focus:outline-none focus:border-primary text-foreground"
                />
              </div>
            </div>

            <div className="divide-y divide-border overflow-y-auto flex-1">
              {filteredConversations.map((c) => {
                const isSelected = c.booking_id === selectedBookingId;
                return (
                  <button
                    key={c.booking_id}
                    type="button"
                    onClick={() => {
                      setSelectedBookingId(c.booking_id);
                      setMobileShowChat(true);
                    }}
                    className={`w-full text-left p-3.5 transition-colors flex flex-col gap-1 ${
                      isSelected
                        ? 'bg-primary-soft/60 border-l-4 border-l-primary'
                        : 'hover:bg-surface-muted/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-xs text-foreground truncate">
                        {c.counterpart_name}
                      </span>
                      {c.unread_count > 0 && (
                        <span className="px-1.5 py-0.5 text-[10px] font-black rounded-full bg-primary text-white">
                          {c.unread_count}
                        </span>
                      )}
                    </div>

                    <div className="text-[11px] font-medium text-foreground/90 truncate">
                      {c.space_title} • Slot {c.space_identifier}
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                      <span className="font-mono truncate">{c.counterpart_public_id || c.booking_reference}</span>
                      <span
                        className={`capitalize px-2 py-0.5 rounded-full font-semibold border ${
                          c.can_send
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-surface-muted text-muted-foreground border-border'
                        }`}
                      >
                        {c.can_send ? c.booking_status.replace(/_/g, ' ') : 'Closed'}
                      </span>
                    </div>

                    {c.conversation.last_message_preview && (
                      <p className="text-[11px] text-muted-foreground truncate pt-0.5">
                        {c.conversation.last_message_preview}
                      </p>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Active Chat Pane */}
          <div
            className={`lg:col-span-8 space-y-2 ${
              !mobileShowChat ? 'hidden lg:block' : 'block'
            }`}
          >
            {activeConversation ? (
              <>
                <div className="flex items-center justify-between gap-2 lg:hidden">
                  <button
                    type="button"
                    onClick={() => setMobileShowChat(false)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control bg-surface border border-border hover:bg-surface-muted text-xs font-semibold text-foreground transition-colors"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>All Conversations</span>
                  </button>
                  <Link
                    href={isHost ? '/host/bookings' : `/account/bookings/${activeConversation.booking_id}`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control bg-primary-soft text-primary border border-primary/25 hover:bg-primary hover:text-white text-xs font-semibold transition-colors"
                  >
                    <Calendar className="w-3.5 h-3.5" />
                    <span>View Booking</span>
                  </Link>
                </div>

                <div className="hidden lg:flex items-center justify-end">
                  <Link
                    href={isHost ? '/host/bookings' : `/account/bookings/${activeConversation.booking_id}`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control bg-primary-soft text-primary border border-primary/25 hover:bg-primary hover:text-white text-xs font-semibold transition-colors"
                  >
                    <span>
                      {isHost ? 'Open in Booking Manifest' : 'Open Booking Pass'} ({activeConversation.booking_reference})
                    </span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </Link>
                </div>

                <BookingChatPanel
                  key={activeConversation.booking_id}
                  bookingId={activeConversation.booking_id}
                  currentUserId={currentUserId}
                  currentUserRole={portalRole}
                  counterpartName={activeConversation.counterpart_name}
                  counterpartPublicId={activeConversation.counterpart_public_id}
                  spaceTitle={activeConversation.space_title}
                  spaceIdentifier={activeConversation.space_identifier}
                  bookingReference={activeConversation.booking_reference}
                  initialMessages={
                    activeConversation.booking_id === initialBookingId ? initialMessages : undefined
                  }
                  canSend={activeConversation.can_send}
                  onMessagesChange={() => {
                    void refreshConversations();
                  }}
                />
              </>
            ) : (
              <div className="bg-surface border border-border rounded-card p-12 text-center text-xs text-muted-foreground">
                Select a booked space conversation to start messaging.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
