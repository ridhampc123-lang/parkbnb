import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { redirect } from 'next/navigation';
import { BookingsClient } from './bookings-client';
import { filterConfirmedBookings } from '@/lib/booking/payment-visibility';
import {
  ensureBookingLifecycleScheduler,
  reconcileBookingsLifecycle,
} from '@/lib/booking/pre-arrival-reminder';

export const dynamic = 'force-dynamic';

export default async function CustomerBookingsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login?next=/account/bookings');
  }

  ensureBookingLifecycleScheduler();
  const rawBookings = filterConfirmedBookings(
    await repository.getBookingsByCustomer(session.user.id)
  );
  const { bookings } = await reconcileBookingsLifecycle(rawBookings);

  return <BookingsClient initialBookings={bookings} />;
}
