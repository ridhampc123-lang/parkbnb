import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { overstayRepo } from '@/lib/overstay/overstay-repository';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { HostBookingsClient } from './host-bookings-client';
import { filterConfirmedBookings } from '@/lib/booking/payment-visibility';
import { redirect } from 'next/navigation';
import {
  ensureBookingLifecycleScheduler,
  reconcileBookingsLifecycle,
} from '@/lib/booking/pre-arrival-reminder';

export const dynamic = 'force-dynamic';

export default async function HostBookingsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login');
  }

  ensureBookingLifecycleScheduler();

  const [rawBookings, ownerRequests, ownerStats] = await Promise.all([
    repository.getBookingsByProvider(session.user.id, 200),
    cancellationRepo.getCancellationRequests({ ownerId: session.user.id }),
    cancellationRepo.getOwnerCancellationStats(session.user.id),
  ]);
  const confirmedRawBookings = filterConfirmedBookings(rawBookings);
  const { bookings } = await reconcileBookingsLifecycle(confirmedRawBookings);

  const extensions = await overstayRepo.getExtensionsForBookingIds(
    bookings.map((b) => b.id),
    300
  );

  return (
    <HostBookingsClient
      bookings={bookings}
      initialExtensions={extensions}
      initialCancellationRequests={ownerRequests}
      ownerStats={ownerStats}
    />
  );
}
