import { locationRepo } from '@/lib/location/location-repository';
import { LocationsClient } from './locations-client';

export const dynamic = 'force-dynamic';

export default async function AdminLocationsPage() {
  const [countries, states, cities] = await Promise.all([
    locationRepo.getCountries(false),
    locationRepo.getStates({ includeStats: true }),
    locationRepo.getCities({ includeStats: true }),
  ]);

  // Fetch initial localities for first city if available
  const firstCityId = cities[0]?.id;
  const initialLocalities = firstCityId
    ? await locationRepo.getLocalities({ cityId: firstCityId })
    : [];

  return (
    <LocationsClient
      initialCountries={countries}
      initialStates={states}
      initialCities={cities}
      initialLocalities={initialLocalities}
    />
  );
}
