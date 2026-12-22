import crypto from 'crypto';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { ensureValidUuid, repository } from '@/lib/db/supabase-repository';
import { isStaffRole } from '@/lib/auth/rbac';
import { isBookingPaymentConfirmed } from '@/lib/booking/payment-visibility';
import { maskCustomerDisplayName } from '@/lib/privacy/customer-privacy';
import { notificationService } from '@/lib/notifications/notification-service';
import { realtimeBus } from '@/lib/realtime/event-bus';
import {
  Booking,
  BookingConversation,
  BookingMessage,
  BookingStatus,
  MessagingConversationView,
  UserRole,
} from '@/types/database';

const ELIGIBLE_BOOKING_STATUSES = new Set<BookingStatus>([
  'confirmed',
  'active',
  'completed',
  'disputed',
]);

const SENDABLE_BOOKING_STATUSES = new Set<BookingStatus>([
  'confirmed',
  'active',
  'disputed',
]);

export function isBookingEligibleForMessaging(booking?: Booking | null): boolean {
  if (!booking) return false;
  return isBookingPaymentConfirmed(booking) && ELIGIBLE_BOOKING_STATUSES.has(booking.status);
}

export function canSendMessageForBooking(booking?: Booking | null): boolean {
  if (!booking) return false;
  return isBookingEligibleForMessaging(booking) && SENDABLE_BOOKING_STATUSES.has(booking.status);
}

export interface SpaceMessagingEligibility {
  isAuthenticated: boolean;
  canMessage: boolean;
  reason: 'LOGIN_REQUIRED' | 'BOOKING_REQUIRED' | 'ELIGIBLE';
  latestBookingId: string | null;
  eligibleBookings: Array<{
    bookingId: string;
    bookingReference: string;
    status: BookingStatus;
    startTime: string;
    endTime: string;
  }>;
}

class MessagingRepository {
  private isLivePostgres(): boolean {
    return getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test';
  }

  private async getAdminClient() {
    if (!this.isLivePostgres()) return null;
    return getSupabaseServiceRoleClient();
  }

  private sanitizeMessageBody(raw: string): string {
    return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  }

  private async loadHostDisplayNames(providerIds: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    await Promise.all(
      Array.from(new Set(providerIds.filter(Boolean))).map(async (pid) => {
        const [prov, prof] = await Promise.all([
          repository.getProviderProfile(pid),
          repository.getProfileById(pid),
        ]);
        const name = prov?.business_name || prof?.full_name || 'Verified Host';
        map.set(pid, name);
      })
    );
    return map;
  }

  /**
   * Checks if a user is logged in AND has an eligible booking for a specific space
   * (either as the booking customer or owning host).
   */
  async getSpaceMessagingEligibility(
    spaceId: string,
    userId?: string | null
  ): Promise<SpaceMessagingEligibility> {
    if (!userId) {
      return {
        isAuthenticated: false,
        canMessage: false,
        reason: 'LOGIN_REQUIRED',
        latestBookingId: null,
        eligibleBookings: [],
      };
    }

    const space = await repository.getSpaceById(spaceId);
    const validSpaceId = ensureValidUuid(space?.id || spaceId);

    const customerBookings = await repository.getBookingsByCustomer(userId);
    const matched = customerBookings
      .filter((b) => {
        const bSpaceUuid = ensureValidUuid(b.space_id);
        const matchesSpace =
          b.space_id === spaceId ||
          (space && b.space_id === space.id) ||
          bSpaceUuid === validSpaceId;
        return matchesSpace && isBookingEligibleForMessaging(b);
      })
      .sort((a, b) => {
        const priority = (s: BookingStatus) =>
          s === 'active' ? 0 : s === 'confirmed' ? 1 : s === 'disputed' ? 2 : 3;
        const pDiff = priority(a.status) - priority(b.status);
        if (pDiff !== 0) return pDiff;
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      });

    if (matched.length === 0) {
      return {
        isAuthenticated: true,
        canMessage: false,
        reason: 'BOOKING_REQUIRED',
        latestBookingId: null,
        eligibleBookings: [],
      };
    }

    return {
      isAuthenticated: true,
      canMessage: true,
      reason: 'ELIGIBLE',
      latestBookingId: matched[0].id,
      eligibleBookings: matched.map((b) => ({
        bookingId: b.id,
        bookingReference: b.booking_customer_reference || b.booking_reference,
        status: b.status,
        startTime: b.start_time,
        endTime: b.end_time,
      })),
    };
  }

  /**
   * Ensures a persistent conversation record exists for an eligible booking.
   */
  async ensureConversationForBooking(booking: Booking): Promise<BookingConversation> {
    const store = getLocalStore();
    const localExisting = store.getBookingConversationByBookingId(booking.id);

    const supabase = await this.getAdminClient();
    const validBookingId = ensureValidUuid(booking.id);
    const validSpaceId = ensureValidUuid(booking.space_id);
    const validCustomerId = ensureValidUuid(booking.customer_id);
    const validProviderId = ensureValidUuid(booking.provider_id);

    if (supabase) {
      try {
        const { data: dbExisting, error: fetchErr } = await supabase
          .from('booking_conversations')
          .select('*')
          .eq('booking_id', validBookingId)
          .maybeSingle();

        if (!fetchErr && dbExisting) {
          const conv = dbExisting as BookingConversation;
          store.saveBookingConversation(conv, false);
          return conv;
        }
      } catch (err) {
        console.warn('[MessagingRepo] Failed to fetch booking_conversation:', err);
      }
    } else if (localExisting) {
      return localExisting;
    }

    const nowIso = new Date().toISOString();
    const created: BookingConversation = {
      id: localExisting?.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(localExisting.id)
        ? localExisting.id
        : crypto.randomUUID(),
      booking_id: booking.id,
      space_id: booking.space_id,
      customer_id: booking.customer_id,
      provider_id: booking.provider_id,
      status: 'active',
      last_message_at: null,
      last_message_preview: null,
      customer_unread_count: 0,
      provider_unread_count: 0,
      created_at: nowIso,
      updated_at: nowIso,
    };

    if (supabase) {
      try {
        const { data: inserted, error: insErr } = await supabase
          .from('booking_conversations')
          .insert({
            id: created.id,
            booking_id: validBookingId,
            space_id: validSpaceId,
            customer_id: validCustomerId,
            provider_id: validProviderId,
            status: 'active',
            customer_unread_count: 0,
            provider_unread_count: 0,
          })
          .select('*')
          .single();

        if (!insErr && inserted) {
          const persisted = inserted as BookingConversation;
          store.saveBookingConversation(persisted, false);
          return persisted;
        }

        // Handle concurrent insert race on unique(booking_id)
        if (insErr?.code === '23505') {
          const { data: raced } = await supabase
            .from('booking_conversations')
            .select('*')
            .eq('booking_id', validBookingId)
            .maybeSingle();
          if (raced) {
            const persisted = raced as BookingConversation;
            store.saveBookingConversation(persisted, false);
            return persisted;
          }
        }

        if (insErr) {
          console.error('[MessagingRepo] Failed to create booking_conversation:', insErr);
        }
      } catch (err) {
        console.error('[MessagingRepo] Exception creating booking_conversation:', err);
      }
    }

    if (localExisting) {
      return localExisting;
    }

    return store.saveBookingConversation(created);
  }

  /**
   * Lists all messageable conversations for an authenticated user (filtered strictly
   * to eligible booked reservations belonging to them).
   */
  async listUserConversations(
    userId: string,
    viewerRole: UserRole | string
  ): Promise<{ conversations: MessagingConversationView[]; unreadTotal: number }> {
    const store = getLocalStore();
    const isHostPortal = viewerRole === 'provider';

    const bookings = isHostPortal
      ? await repository.getBookingsByProvider(userId)
      : await repository.getBookingsByCustomer(userId);

    const eligibleBookings = bookings.filter((b) => isBookingEligibleForMessaging(b));
    if (eligibleBookings.length === 0) {
      return { conversations: [], unreadTotal: 0 };
    }

    // Load DB conversations in one query when live
    const dbConvsByBooking = new Map<string, BookingConversation>();
    const supabase = await this.getAdminClient();
    if (supabase) {
      try {
        const validUserId = ensureValidUuid(userId);
        const col = isHostPortal ? 'provider_id' : 'customer_id';
        const { data } = await supabase
          .from('booking_conversations')
          .select('*')
          .eq(col, validUserId);
        if (Array.isArray(data)) {
          for (const row of data as BookingConversation[]) {
            dbConvsByBooking.set(row.booking_id, row);
            store.saveBookingConversation(row, false);
          }
        }
      } catch {
        // Table not yet migrated -> store fallback
      }
    }

    const hostNames = isHostPortal
      ? new Map<string, string>()
      : await this.loadHostDisplayNames(eligibleBookings.map((b) => b.provider_id));

    const views: MessagingConversationView[] = [];
    let unreadTotal = 0;

    for (const b of eligibleBookings) {
      const conv =
        dbConvsByBooking.get(b.id) ||
        store.getBookingConversationByBookingId(b.id) || {
          id: `pending-${b.id}`,
          booking_id: b.id,
          space_id: b.space_id,
          customer_id: b.customer_id,
          provider_id: b.provider_id,
          status: 'active' as const,
          last_message_at: null,
          last_message_preview: null,
          customer_unread_count: 0,
          provider_unread_count: 0,
          created_at: b.created_at,
          updated_at: b.updated_at,
        };

      const unreadCount = isHostPortal
        ? Number(conv.provider_unread_count || 0)
        : Number(conv.customer_unread_count || 0);
      unreadTotal += unreadCount;

      const counterpartName = isHostPortal
        ? b.customer_display_name || maskCustomerDisplayName('Verified Parker')
        : hostNames.get(b.provider_id) || 'Verified Host';

      const counterpartPublicId = isHostPortal
        ? b.customer_public_id || 'PBN-C-VERIFIED'
        : b.owner_public_id || b.space?.owner_public_id || 'PBN-O-VERIFIED';

      views.push({
        conversation: conv,
        booking_id: b.id,
        booking_reference: b.booking_reference,
        booking_customer_reference: b.booking_customer_reference || null,
        booking_status: b.status,
        start_time: b.start_time,
        end_time: b.end_time,
        space_id: b.space_id,
        space_title: b.space?.title || 'Parking Space',
        space_identifier: b.space?.identifier || 'Bay',
        space_public_id: b.space_public_id || b.space?.space_public_id || null,
        counterpart_name: counterpartName,
        counterpart_public_id: counterpartPublicId,
        counterpart_role: isHostPortal ? 'customer' : 'provider',
        unread_count: unreadCount,
        can_send: conv.status === 'active' && canSendMessageForBooking(b),
      });
    }

    views.sort((a, b) => {
      const aTime = new Date(
        a.conversation.last_message_at || a.start_time || a.conversation.updated_at
      ).getTime();
      const bTime = new Date(
        b.conversation.last_message_at || b.start_time || b.conversation.updated_at
      ).getTime();
      return bTime - aTime;
    });

    return { conversations: views, unreadTotal };
  }

  /**
   * Fetches ordered messages for a booking conversation and marks incoming messages read.
   */
  async getConversationMessages(params: {
    bookingId: string;
    viewerId: string;
    viewerRole: UserRole | string;
    markRead?: boolean;
  }): Promise<{
    allowed: boolean;
    error?: string;
    conversation?: BookingConversation;
    messages: BookingMessage[];
    booking?: Booking;
    canSend?: boolean;
  }> {
    const booking = await repository.getBookingById(params.bookingId);
    if (!booking) {
      return { allowed: false, error: 'Booking not found.', messages: [] };
    }

    const isParticipant =
      booking.customer_id === params.viewerId || booking.provider_id === params.viewerId;
    const isAdmin = isStaffRole(params.viewerRole);

    if (!isParticipant && !isAdmin) {
      return {
        allowed: false,
        error: 'Unauthorized: You are not a participant of this booking.',
        messages: [],
      };
    }

    if (!isBookingEligibleForMessaging(booking)) {
      return {
        allowed: false,
        error: 'Direct messaging is only available after booking confirmation.',
        messages: [],
      };
    }

    const store = getLocalStore();
    const conversation = await this.ensureConversationForBooking(booking);

    let messages: BookingMessage[] = store.getMessagesByConversationId(conversation.id);
    const supabase = await this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('booking_messages')
          .select('*')
          .eq('booking_id', ensureValidUuid(booking.id))
          .order('created_at', { ascending: true });

        if (!error && Array.isArray(data)) {
          messages = data as BookingMessage[];
          store.setConversationMessages(conversation.id, messages, false);
        }
      } catch {
        // Fallback to store
      }
    }

    if (params.markRead !== false && isParticipant) {
      await this.markConversationRead({
        bookingId: booking.id,
        conversationId: conversation.id,
        readerId: params.viewerId,
        booking,
      });
    }

    return {
      allowed: true,
      conversation,
      messages,
      booking,
      canSend: conversation.status === 'active' && canSendMessageForBooking(booking),
    };
  }

  async markConversationRead(params: {
    bookingId: string;
    conversationId?: string;
    readerId: string;
    booking?: Booking;
  }): Promise<void> {
    const store = getLocalStore();
    const booking = params.booking || (await repository.getBookingById(params.bookingId));
    if (!booking) return;

    const conv =
      (params.conversationId ? store.getBookingConversationById(params.conversationId) : null) ||
      store.getBookingConversationByBookingId(booking.id);
    const conversationId = params.conversationId || conv?.id;
    if (!conversationId) return;

    const changed = store.markConversationMessagesRead(conversationId, params.readerId);
    const supabase = await this.getAdminClient();
    if (supabase) {
      try {
        const nowIso = new Date().toISOString();
        const validConvId = ensureValidUuid(conversationId);
        const validReaderId = ensureValidUuid(params.readerId);

        await supabase
          .from('booking_messages')
          .update({ is_read: true, read_at: nowIso })
          .eq('conversation_id', validConvId)
          .neq('sender_id', validReaderId)
          .eq('is_read', false);

        const convUpdate: Record<string, unknown> = { updated_at: nowIso };
        if (booking.customer_id === params.readerId) {
          convUpdate.customer_unread_count = 0;
        }
        if (booking.provider_id === params.readerId) {
          convUpdate.provider_unread_count = 0;
        }
        await supabase
          .from('booking_conversations')
          .update(convUpdate)
          .eq('id', validConvId);
      } catch {
        // Non-blocking
      }
    }

    if (changed > 0) {
      realtimeBus.emit({
        domain: 'message',
        action: 'MESSAGE_READ',
        entityId: conversationId,
        bookingId: booking.id,
        spaceId: booking.space_id,
        customerId: booking.customer_id,
        providerId: booking.provider_id,
      });
    }
  }

  /**
   * Sends a validated direct message between Customer and Owner for a booked space.
   */
  async sendDirectMessage(params: {
    bookingId: string;
    senderId: string;
    senderRole: UserRole | string;
    body: string;
  }): Promise<{
    success: boolean;
    error?: string;
    message?: BookingMessage;
    conversation?: BookingConversation;
  }> {
    const cleanBody = this.sanitizeMessageBody(params.body || '');
    if (!cleanBody) {
      return { success: false, error: 'Message cannot be empty.' };
    }
    if (cleanBody.length > 1500) {
      return { success: false, error: 'Message cannot exceed 1,500 characters.' };
    }

    const booking = await repository.getBookingById(params.bookingId);
    if (!booking) {
      return { success: false, error: 'Booking reservation not found.' };
    }

    const isCustomer = booking.customer_id === params.senderId;
    const isProvider = booking.provider_id === params.senderId;
    const isAdmin = isStaffRole(params.senderRole);

    if (!isCustomer && !isProvider && !isAdmin) {
      return {
        success: false,
        error: 'Unauthorized: Only the booking customer and space owner can message in this thread.',
      };
    }

    if (!isBookingEligibleForMessaging(booking)) {
      return {
        success: false,
        error: 'You must complete a booking for this parking space before messaging the host.',
      };
    }

    if (!canSendMessageForBooking(booking)) {
      return {
        success: false,
        error: 'This booking is closed. You can view past messages, but new messages cannot be sent.',
      };
    }

    const effectiveRole: BookingMessage['sender_role'] =
      isCustomer && isProvider
        ? params.senderRole === 'provider'
          ? 'provider'
          : 'customer'
        : isCustomer
          ? 'customer'
          : isProvider
            ? 'provider'
            : 'admin';

    const store = getLocalStore();
    let conv = await this.ensureConversationForBooking(booking);
    const nowIso = new Date().toISOString();

    const msg: BookingMessage = {
      id: crypto.randomUUID(),
      conversation_id: conv.id,
      booking_id: booking.id,
      sender_id: params.senderId,
      sender_role: effectiveRole,
      body: cleanBody,
      is_read: false,
      read_at: null,
      created_at: nowIso,
    };

    const preview = cleanBody.length > 90 ? `${cleanBody.slice(0, 87)}...` : cleanBody;
    const updatedConv: BookingConversation = {
      ...conv,
      last_message_at: nowIso,
      last_message_preview: preview,
      customer_unread_count:
        effectiveRole === 'customer' ? 0 : (conv.customer_unread_count || 0) + 1,
      provider_unread_count:
        effectiveRole === 'provider' ? 0 : (conv.provider_unread_count || 0) + 1,
      updated_at: nowIso,
    };

    const supabase = await this.getAdminClient();
    if (supabase) {
      try {
        let { error: msgErr } = await supabase.from('booking_messages').insert({
          id: msg.id,
          conversation_id: ensureValidUuid(conv.id),
          booking_id: ensureValidUuid(booking.id),
          sender_id: ensureValidUuid(params.senderId),
          sender_role: effectiveRole,
          body: msg.body,
          is_read: false,
          created_at: msg.created_at,
        });

        // If FK violation on conversation_id (stale local cache), re-ensure conversation in DB and retry once
        if (msgErr?.code === '23503') {
          const refreshedConv = await this.ensureConversationForBooking(booking);
          if (refreshedConv.id !== conv.id) {
            conv = refreshedConv;
            msg.conversation_id = refreshedConv.id;
            updatedConv.id = refreshedConv.id;
          }
          const retryRes = await supabase.from('booking_messages').insert({
            id: msg.id,
            conversation_id: ensureValidUuid(conv.id),
            booking_id: ensureValidUuid(booking.id),
            sender_id: ensureValidUuid(params.senderId),
            sender_role: effectiveRole,
            body: msg.body,
            is_read: false,
            created_at: msg.created_at,
          });
          msgErr = retryRes.error;
        }

        if (msgErr) {
          console.error('[MessagingRepo] Failed to store booking message:', msgErr);
          return {
            success: false,
            error: 'Unable to send and store message right now. Please try again.',
          };
        }

        const { error: convErr } = await supabase
          .from('booking_conversations')
          .update({
            last_message_at: nowIso,
            last_message_preview: preview,
            customer_unread_count: updatedConv.customer_unread_count,
            provider_unread_count: updatedConv.provider_unread_count,
            updated_at: nowIso,
          })
          .eq('id', ensureValidUuid(conv.id));

        if (convErr) {
          console.warn('[MessagingRepo] Failed to update booking_conversation metadata:', convErr);
        }
      } catch (err) {
        console.error('[MessagingRepo] DB insert exception:', err);
        return {
          success: false,
          error: 'Unable to send and store message right now. Please try again.',
        };
      }
    }

    store.saveBookingConversation(updatedConv);
    store.appendBookingMessage(msg);

    realtimeBus.emit({
      domain: 'message',
      action: 'NEW_MESSAGE',
      entityId: msg.id,
      bookingId: booking.id,
      spaceId: booking.space_id,
      customerId: booking.customer_id,
      providerId: booking.provider_id,
      patch: { message: msg },
    });

    // Notify recipient via in-app + FCM push notification
    const recipientUserId =
      effectiveRole === 'customer' ? booking.provider_id : booking.customer_id;
    const recipientRole = effectiveRole === 'customer' ? 'provider' : 'customer';
    const recipientLink =
      recipientRole === 'provider'
        ? `/host/messages?bookingId=${booking.id}`
        : `/account/messages?bookingId=${booking.id}`;

    try {
      await notificationService.sendNotification({
        userId: recipientUserId,
        recipientRole,
        eventType: 'BOOKING_MESSAGE_RECEIVED',
        title:
          effectiveRole === 'customer'
            ? `New Message from Driver (${booking.customer_public_id || 'Booked Driver'})`
            : `Message from Parking Host (${booking.space?.title || 'Booked Space'})`,
        message: preview,
        bookingId: booking.id,
        link: recipientLink,
        idempotencyKey: `booking_msg:${msg.id}`,
      });
    } catch {
      // Notification failure must never block delivered direct message
    }

    return {
      success: true,
      message: msg,
      conversation: updatedConv,
    };
  }
}

export const messagingRepo = new MessagingRepository();
