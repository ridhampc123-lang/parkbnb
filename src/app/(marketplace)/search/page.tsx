import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { getServerSession } from '@/lib/auth/session';
import { hasVerifiedSession } from '@/lib/auth/rbac';
import { locationRepo } from '@/lib/location/location-repository';
import { SearchClient } from './search-client';
import { Loader2 } from 'lucide-react';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';

interface SearchPageProps {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

export default async function SearchPage({ searchParams }: SearchPageProps) {
  const params = await searchParams;
  const cookieStore = await cookies();

  const paramCityId = typeof params.cityId === 'string' ? params.cityId : undefined;
  const paramCity = typeof params.city === 'string' ? params.city : undefined;
  const cookieCityId = cookieStore.get('parkbnb_city_id')?.value;
  const cookieCityName = cookieStore.get('parkbnb_city_name')?.value;

  const resolvedCityId = paramCityId && paramCityId !== 'all' ? paramCityId : !paramCity ? cookieCityId : undefined;
  const resolvedCityName = paramCity && paramCity !== 'all' ? paramCity : !paramCityId ? cookieCityName : undefined;

  const [{ spaces: approvedSpaces, city }, session] = await Promise.all([
    locationRepo.searchApprovedSpacesStrict({
      cityId: resolvedCityId,
      cityName: resolvedCityName,
      limit: 100,
    }),
    getServerSession(),
  ]);
  const viewerRole = hasVerifiedSession(session) ? session.role : null;

  return (
    <Suspense
      fallback={
        <div className="flex-1 flex items-center justify-center p-12 text-muted-foreground">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
        </div>
      }
    >
      <SearchClient
        initialSpaces={approvedSpaces}
        initialCityName={city?.name || resolvedCityName || ''}
        initialCityId={city?.id || resolvedCityId || ''}
        viewerRole={viewerRole}
      />
    </Suspense>
  );
}
