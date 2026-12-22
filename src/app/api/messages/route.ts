import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth/session';
import { messagingRepo } from '@/lib/messaging/messaging-repository';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return NextResponse.json(
      { success: false, error: 'Authentication required. Please log in.' },
      { status: 401 }
    );
  }
  const maintRes = await rejectIfMaintenanceForApi(session.role);
  if (maintRes) return maintRes;

  const bookingId = req.nextUrl.searchParams.get('bookingId')?.trim();
  const markRead = req.nextUrl.searchParams.get('markRead') !== 'false';

  if (bookingId) {
    const thread = await messagingRepo.getConversationMessages({
      bookingId,
      viewerId: session.user.id,
      viewerRole: session.role,
      markRead,
    });

    if (!thread.allowed) {
      return NextResponse.json(
        { success: false, error: thread.error || 'Access denied.', messages: [] },
        { status: thread.error === 'Booking not found.' ? 404 : 403 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        conversation: thread.conversation,
        messages: thread.messages,
        canSend: thread.canSend ?? true,
        bookingStatus: thread.booking?.status ?? null,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const inbox = await messagingRepo.listUserConversations(session.user.id, session.role);
  return NextResponse.json(
    {
      success: true,
      conversations: inbox.conversations,
      unreadTotal: inbox.unreadTotal,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(req: NextRequest) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return NextResponse.json(
      { success: false, error: 'Please log in and book this space to send direct messages.' },
      { status: 401 }
    );
  }
  const maintRes = await rejectIfMaintenanceForApi(session.role);
  if (maintRes) return maintRes;

  const payload = await req.json().catch(() => ({}));
  const bookingId = typeof payload?.bookingId === 'string' ? payload.bookingId.trim() : '';
  const body = typeof payload?.body === 'string' ? payload.body : '';

  if (!bookingId) {
    return NextResponse.json({ success: false, error: 'bookingId is required.' }, { status: 400 });
  }

  const res = await messagingRepo.sendDirectMessage({
    bookingId,
    senderId: session.user.id,
    senderRole: session.role,
    body,
  });

  if (!res.success) {
    const status = res.error?.includes('Unauthorized') ? 403 : 400;
    return NextResponse.json({ success: false, error: res.error }, { status });
  }

  return NextResponse.json(
    { success: true, message: res.message, conversation: res.conversation },
    { status: 201, headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function PATCH(req: NextRequest) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
  }
  const maintRes = await rejectIfMaintenanceForApi(session.role);
  if (maintRes) return maintRes;

  const payload = await req.json().catch(() => ({}));
  const bookingId = typeof payload?.bookingId === 'string' ? payload.bookingId.trim() : '';
  if (!bookingId) {
    return NextResponse.json({ success: false, error: 'bookingId is required.' }, { status: 400 });
  }

  await messagingRepo.markConversationRead({
    bookingId,
    readerId: session.user.id,
  });

  return NextResponse.json({ success: true });
}
