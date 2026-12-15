import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { overstayRepo } from '@/lib/overstay/overstay-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { BookingsClient } from './bookings-client';
import { filterConfirmedBookings } from '@/lib/booking/payment-visibility';

export const dynamic = 'force-dynamic';

export default async function AdminBookingsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const [rawBookings, profiles, spaces, providerProfiles, allExtensions] = await Promise.all([
    repository.getAllBookings(500),
    repository.getAllProfiles(500),
    repository.getAllSpaces(500),
    repository.getAllProviderProfiles(500),
    overstayRepo.getAllExtensions(300),
  ]);
  const bookings = filterConfirmedBookings(rawBookings);

  const profileMap = new Map(profiles.map((p) => [p.id, p]));
  const spaceMap = new Map(spaces.map((s) => [s.id, s]));
  const providerMap = new Map(providerProfiles.map((pr) => [pr.id, pr]));

  const enrichedBookings = bookings.map((b) => {
    const cust = profileMap.get(b.customer_id) || b.customer;
    const spc = spaceMap.get(b.space_id) || b.space;
    const prov = providerMap.get(b.provider_id);
    const ownerProfile = profileMap.get(b.provider_id);

    return {
      ...b,
      customer: cust,
      space: spc,
      ownerName: prov?.business_name || ownerProfile?.full_name || b.owner_public_id || 'Owner',
      ownerEmail: ownerProfile?.email || null,
      ownerPhone: ownerProfile?.phone || null,
    };
  });

  const store = getLocalStore();
  const failedNotifications = store
    .getAllNotificationEvents()
    .filter((n) => n.delivery_status === 'failed');

  return (
    <BookingsClient
      initialBookings={enrichedBookings}
      initialExtensions={allExtensions}
      initialFailedNotifications={failedNotifications}
    />
  );
}
