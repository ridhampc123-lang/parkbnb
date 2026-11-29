import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { redirect } from 'next/navigation';
import { BookingsClient } from './bookings-client';

export const dynamic = 'force-dynamic';

export default async function CustomerBookingsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login?next=/account/bookings');
  }

  const bookings = await repository.getBookingsByCustomer(session.user.id);

  return <BookingsClient initialBookings={bookings} />;
}
