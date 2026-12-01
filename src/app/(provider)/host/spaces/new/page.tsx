import { getServerSession } from '@/lib/auth/session';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { repository } from '@/lib/db/supabase-repository';
import { locationRepo } from '@/lib/location/location-repository';
import { redirect } from 'next/navigation';
import { NewSpaceClient } from './new-space-client';

export const dynamic = 'force-dynamic';

export default async function NewSpacePage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login?next=/host/spaces/new');
  }

  const store = getLocalStore();
  const listingTitles = store.getListingTitleOptions();
  const [provider, countries, states, cities] = await Promise.all([
    repository.getProviderProfile(session.user.id),
    locationRepo.getCountries(true),
    locationRepo.getStates({ activeOnly: true }),
    locationRepo.getCities({ activeOnly: true }),
  ]);

  return (
    <NewSpaceClient
      initialTitles={listingTitles}
      existingProvider={provider || undefined}
      userFullName={session.profile?.full_name || ''}
      initialCountries={countries}
      initialStates={states}
      initialCities={cities}
    />
  );
}
