import { repository } from '@/lib/db/supabase-repository';
import { BookingsClient } from './bookings-client';

export const dynamic = 'force-dynamic';

export default async function AdminBookingsPage() {
  const bookings = await repository.getAllBookings();

  return <BookingsClient initialBookings={bookings} />;
}
