import { cookies } from 'next/headers';
import { getServerSession } from '@/lib/auth/session';
import { hasVerifiedSession } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { locationRepo } from '@/lib/location/location-repository';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { quickBookService } from '@/lib/quick-book/quick-book-service';
import { QuickBookClient } from './quick-book-client';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export const metadata = {
  title: 'Quick Book — Park Now | ParkBnB',
  description:
    'Find nearby verified parking available right now with instant 5-minute hold protection, real-time capacity, and direct navigation.',
};

export default async function QuickBookPage(props: {
  searchParams: Promise<{
    city?: string;
    cityId?: string;
    destination?: string;
    lat?: string;
    lng?: string;
    durationMinutes?: string;
  }>;
}) {
  const searchParams = await props.searchParams;
  const cookieStore = await cookies();
  const [globalConfig, cities, policy, session] = await Promise.all([
    quickBookService.getGlobalConfig(),
    locationRepo.getCities({ activeOnly: true }),
    cancellationRepo.getActivePolicy('standard_parking'),
    getServerSession(),
  ]);

  const initialCityId =
    searchParams.cityId ||
    cookieStore.get('parkbnb_city_id')?.value ||
    cities[0]?.id ||
    undefined;
  const initialCityName =
    searchParams.city ||
    cookieStore.get('parkbnb_city_name')?.value ||
    session.profile?.preferred_city ||
    cities[0]?.name ||
    undefined;

  const lat = searchParams.lat ? Number(searchParams.lat) : undefined;
  const lng = searchParams.lng ? Number(searchParams.lng) : undefined;
  const durationMinutes = Math.max(
    globalConfig.minDurationMinutes || 30,
    Math.min(globalConfig.maxDurationMinutes || 720, Number(searchParams.durationMinutes || 60) || 60)
  );

  const startIso = new Date().toISOString();
  const endIso = new Date(Date.now() + durationMinutes * 60_000).toISOString();

  const discovery = await quickBookService.discoverNearbyQuickBookSpaces({
    lat: lat !== undefined && !isNaN(lat) ? lat : undefined,
    lng: lng !== undefined && !isNaN(lng) ? lng : undefined,
    cityId: initialCityId,
    cityName: initialCityName,
    destination: searchParams.destination || undefined,
    startTime: startIso,
    endTime: endIso,
    excludeCustomerId: session.isAuthenticated && session.user ? session.user.id : undefined,
    limit: 30,
  });

  const isVerified = hasVerifiedSession(session);
  const isCustomerSession = isVerified && session.user && session.role === 'customer';

  const vehicles =
    isCustomerSession && session.user
      ? await repository.getVehiclesByCustomer(session.user.id)
      : [];

  return (
    <QuickBookClient
      initialGlobalConfig={globalConfig}
      initialDiscovery={discovery}
      activeCities={cities}
      initialCityName={initialCityName || discovery.cityName || ''}
      initialCityId={initialCityId || ''}
      initialDurationMinutes={durationMinutes}
      activePolicy={policy}
      initialVehicles={vehicles}
      viewerRole={isVerified ? session.role : null}
      user={
        isCustomerSession && session.user
          ? {
              id: session.user.id,
              fullName: session.profile?.full_name || 'Verified Driver',
              phone: session.profile?.phone || '',
              email: session.profile?.email || '',
            }
          : null
      }
    />
  );
}
