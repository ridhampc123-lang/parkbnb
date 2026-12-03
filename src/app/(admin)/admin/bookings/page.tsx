import { repository } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { BookingsClient } from './bookings-client';

export const dynamic = 'force-dynamic';

export default async function AdminBookingsPage() {
  const bookings = await repository.getAllBookings();
  const store = getLocalStore();
  const allExtensions = store.getAllExtensions();
  const failedNotifications = store
    .getAllNotificationEvents()
    .filter((n) => n.delivery_status === 'failed');

  return (
    <BookingsClient
      initialBookings={bookings}
      initialExtensions={allExtensions}
      initialFailedNotifications={failedNotifications}
    />
  );
}
