'use server';

import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { messagingRepo } from '@/lib/messaging/messaging-repository';
import { ensureServiceNotInMaintenance } from '@/lib/maintenance/maintenance-service';

export async function getSpaceMessagingEligibilityAction(spaceId: string) {
  const session = await getServerSession();
  const maintBlock = await ensureServiceNotInMaintenance(session.isAuthenticated ? session.role : null);
  if (maintBlock) {
    return { canMessage: false, reason: maintBlock.error };
  }
  if (!session.isAuthenticated || !session.user) {
    return messagingRepo.getSpaceMessagingEligibility(spaceId, null);
  }
  return messagingRepo.getSpaceMessagingEligibility(spaceId, session.user.id);
}

export async function getBookingMessagesAction(bookingId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { allowed: false, error: 'Please log in to view messages.', messages: [] };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) {
    return { allowed: false, error: maintBlock.error, messages: [] };
  }

  return messagingRepo.getConversationMessages({
    bookingId,
    viewerId: session.user.id,
    viewerRole: session.role,
    markRead: true,
  });
}

export async function sendBookingMessageAction(params: {
  bookingId: string;
  body: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { success: false, error: 'Please log in and book this space to send messages.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) {
    return { success: false, error: maintBlock.error };
  }

  const res = await messagingRepo.sendDirectMessage({
    bookingId: params.bookingId,
    senderId: session.user.id,
    senderRole: session.role,
    body: params.body,
  });

  if (res.success) {
    revalidatePath('/account/messages');
    revalidatePath('/host/messages');
    revalidatePath(`/account/bookings/${params.bookingId}`);
  }

  return res;
}

export async function markConversationReadAction(bookingId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { success: false };
  }

  await messagingRepo.markConversationRead({
    bookingId,
    readerId: session.user.id,
  });

  return { success: true };
}
