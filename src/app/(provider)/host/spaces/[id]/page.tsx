import { getServerSession } from '@/lib/auth/session';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { repository } from '@/lib/db/supabase-repository';
import { locationRepo } from '@/lib/location/location-repository';
import { quickBookService } from '@/lib/quick-book/quick-book-service';
import { redirect, notFound } from 'next/navigation';
import { HostSpaceDetailClient } from './space-detail-client';

export const dynamic = 'force-dynamic';

interface HostSpaceDetailPageProps {
  params: Promise<{ id: string }>;
}

export default async function HostSpaceDetailPage({ params }: HostSpaceDetailPageProps) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login');
  }

  const { id } = await params;
  const store = getLocalStore();
  const space = (await repository.getSpaceById(id)) || store.getSpaceById(id);

  if (!space || (space.provider_id !== session.user.id && session.role !== 'admin')) {
    notFound();
  }

  const [allBookings, blocks, states, cities, quickBookSettings] = await Promise.all([
    repository.getBookingsByProvider(session.user.id),
    Promise.resolve(store.getAvailabilityBlocks(id)),
    locationRepo.getStates({ activeOnly: true }),
    locationRepo.getCities({ activeOnly: true }),
    quickBookService.getListingSettings(space),
  ]);

  const spaceBookings = allBookings.filter((b) => b.space_id === id);
  const activeBookings = spaceBookings.filter((b) => b.status === 'confirmed' || b.status === 'active');

  return (
    <HostSpaceDetailClient
      space={space}
      allBookingsCount={spaceBookings.length}
      activeBookingsCount={activeBookings.length}
      blocks={blocks}
      availableStates={states}
      availableCities={cities}
      initialQuickBookSettings={quickBookSettings}
    />
  );
}
