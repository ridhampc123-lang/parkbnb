import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { HostBookingsClient } from './host-bookings-client';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

export default async function HostBookingsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login');
  }

  const [bookings, ownerRequests, ownerStats] = await Promise.all([
    repository.getBookingsByProvider(session.user.id),
    cancellationRepo.getCancellationRequests({ ownerId: session.user.id }),
    cancellationRepo.getOwnerCancellationStats(session.user.id),
  ]);

  const store = getLocalStore();
  const extensions = store
    .getAllExtensions()
    .filter((e) => bookings.some((b) => b.id === e.booking_id));

  return (
    <HostBookingsClient
      bookings={bookings}
      initialExtensions={extensions}
      initialCancellationRequests={ownerRequests}
      ownerStats={ownerStats}
    />
  );
}
