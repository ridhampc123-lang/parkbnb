import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { BookingsClient } from './bookings-client';

export const dynamic = 'force-dynamic';

export default async function AdminBookingsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const [bookings, profiles, spaces, providers] = await Promise.all([
    repository.getAllBookings(500),
    repository.getAllProfiles(),
    repository.getAllSpaces(),
    repository.getAllHosts(),
  ]);

  const profileMap = new Map(profiles.map((p) => [p.id, p]));
  const spaceMap = new Map(spaces.map((s) => [s.id, s]));
  const hostMap = new Map(providers.map((h) => [h.provider.id, h]));

  const enrichedBookings = bookings.map((b) => {
    const cust = profileMap.get(b.customer_id) || b.customer;
    const spc = spaceMap.get(b.space_id) || b.space;
    const h = hostMap.get(b.provider_id);
    const ownerProfile = h?.profile || profileMap.get(b.provider_id);

    return {
      ...b,
      customer: cust,
      space: spc,
      ownerName: h?.provider?.business_name || ownerProfile?.full_name || b.owner_public_id || 'Owner',
      ownerEmail: ownerProfile?.email || null,
      ownerPhone: ownerProfile?.phone || null,
    };
  });

  const store = getLocalStore();
  const allExtensions = store.getAllExtensions();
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
