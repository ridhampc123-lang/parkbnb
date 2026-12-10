'use server';

import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { messagingRepo } from '@/lib/messaging/messaging-repository';

export async function getSpaceMessagingEligibilityAction(spaceId: string) {
  const session = await getServerSession();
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
