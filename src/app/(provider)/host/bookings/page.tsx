import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { HostBookingsClient } from './host-bookings-client';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

export default async function HostBookingsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login');
  }

  const bookings = await repository.getBookingsByProvider(session.user.id);

  return <HostBookingsClient bookings={bookings} />;
}
