import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { hasVerifiedSession, isStaffRole } from '@/lib/auth/rbac';
import { messagingRepo } from '@/lib/messaging/messaging-repository';
import { MessagesInboxClient } from '@/components/messages/messages-inbox-client';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Messages | ParkBnB Driver',
};

export default async function CustomerMessagesPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const session = await getServerSession();
  if (!hasVerifiedSession(session) || !session.user || !session.profile) {
    redirect('/login?next=/account/messages');
  }
  if (isStaffRole(session.role)) {
    redirect('/admin');
  }
  if (session.role === 'provider') {
    redirect('/host/messages');
  }

  const query = await searchParams;
  const requestedBookingId = typeof query.bookingId === 'string' ? query.bookingId.trim() : null;

  const inbox = await messagingRepo.listUserConversations(session.user.id, 'customer');
  const activeBookingId = requestedBookingId || inbox.conversations[0]?.booking_id || null;

  const initialThread = activeBookingId
    ? await messagingRepo.getConversationMessages({
        bookingId: activeBookingId,
        viewerId: session.user.id,
        viewerRole: session.role,
        markRead: true,
      })
    : null;

  return (
    <MessagesInboxClient
      portalRole="customer"
      currentUserId={session.user.id}
      initialConversations={inbox.conversations}
      initialBookingId={activeBookingId}
      initialMessages={initialThread?.allowed ? initialThread.messages : undefined}
    />
  );
}
