import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { messagingRepo } from '@/lib/messaging/messaging-repository';
import { MessagesInboxClient } from '@/components/messages/messages-inbox-client';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Driver Messages | ParkBnB Host',
};

export default async function HostMessagesPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login?next=/host/messages');
  }
  if (session.role === 'customer') {
    redirect('/account/messages');
  }

  const query = await searchParams;
  const requestedBookingId = typeof query.bookingId === 'string' ? query.bookingId.trim() : null;

  const inbox = await messagingRepo.listUserConversations(session.user.id, 'provider');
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
      portalRole="provider"
      currentUserId={session.user.id}
      initialConversations={inbox.conversations}
      initialBookingId={activeBookingId}
      initialMessages={initialThread?.allowed ? initialThread.messages : undefined}
    />
  );
}
