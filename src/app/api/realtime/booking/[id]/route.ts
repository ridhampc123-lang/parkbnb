import { NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { overstayRepo } from '@/lib/overstay/overstay-repository';
import { isAdminRealtimeRole } from '@/lib/realtime/event-bus';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';
import { isBookingPaymentConfirmed } from '@/lib/booking/payment-visibility';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
  }
  const maintRes = await rejectIfMaintenanceForApi(session.role);
  if (maintRes) return maintRes;

  const { id } = await context.params;
  const booking = (await repository.getBookingById(id)) || getLocalStore().getBookingById(id);

  if (!booking) {
    return NextResponse.json({ error: 'Booking not found.' }, { status: 404 });
  }

  const isAuthorized =
    booking.customer_id === session.user.id ||
    booking.provider_id === session.user.id ||
    isAdminRealtimeRole(session.role);

  if (!isAuthorized) {
    return NextResponse.json({ error: 'Forbidden.' }, { status: 403 });
  }

  const [extensions, history] = await Promise.all([
    overstayRepo.getExtensionsForBooking(booking.id, { reconcilePending: true }),
    overstayRepo.getBookingStatusHistory(booking.id),
  ]);
  const freshBooking =
    (await repository.getBookingById(id)) || getLocalStore().getBookingById(id) || booking;

  // Never expose unconfirmed temporary holds to Owner/Host or Admin realtime subscribers
  const confirmed = isBookingPaymentConfirmed(freshBooking);
  if (!confirmed && freshBooking.customer_id !== session.user.id) {
    return NextResponse.json(
      {
        success: true,
        hiddenUntilConfirmed: true,
        booking: null,
        extensions: [],
        history: [],
        timestamp: new Date().toISOString(),
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        },
      }
    );
  }

  return NextResponse.json(
    {
      success: true,
      hiddenUntilConfirmed: !confirmed,
      booking: freshBooking,
      extensions,
      history,
      timestamp: new Date().toISOString(),
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      },
    }
  );
}
