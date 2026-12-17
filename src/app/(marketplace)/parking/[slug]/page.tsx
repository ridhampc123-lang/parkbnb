import Link from 'next/link';
import { repository } from '@/lib/db/supabase-repository';
import { locationRepo } from '@/lib/location/location-repository';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { getServerSession } from '@/lib/auth/session';
import { hasVerifiedSession } from '@/lib/auth/rbac';
import { SpaceDetailClient } from './space-detail-client';
import { Car, ArrowLeft, AlertTriangle } from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function SpacePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { slug } = await params;
  const query = await searchParams;
  const requestedCity = typeof query.city === 'string' ? query.city.trim() : undefined;

  const space = await repository.getSpaceById(slug);

  if (!space) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center space-y-4">
        <div className="w-16 h-16 rounded-full bg-surface-muted text-muted-foreground flex items-center justify-center mx-auto">
          <Car className="w-8 h-8 stroke-1" />
        </div>
        <h1 className="text-xl font-bold text-foreground">Parking Space Not Found</h1>
        <p className="text-xs text-muted-foreground max-w-md mx-auto">
          The requested parking space does not exist or may have been unlisted by the host.
        </p>
        <Link
          href="/search"
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-primary text-white text-xs font-semibold rounded-control shadow transition-colors mt-2"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to Parking Search</span>
        </Link>
      </div>
    );
  }

  // Validate that the listing's city is active and matches requested city context
  const activeCities = await locationRepo.getCities({ activeOnly: true });
  const spaceCityName = (space.property?.city || '').trim();
  const isCityActive =
    activeCities.length === 0 ||
    activeCities.some(
      (c) =>
        (space.property?.city_id && c.id === space.property.city_id) ||
        c.name.toLowerCase() === spaceCityName.toLowerCase()
    );

  if (!isCityActive) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center space-y-4">
        <div className="w-16 h-16 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center mx-auto border border-amber-200">
          <AlertTriangle className="w-8 h-8" />
        </div>
        <h1 className="text-xl font-bold text-foreground">City Service Unavailable</h1>
        <p className="text-xs text-muted-foreground max-w-md mx-auto">
          Parking spaces in <strong>{spaceCityName || 'this city'}</strong> are currently inactive and not accepting new bookings.
        </p>
        <Link
          href="/search"
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-primary text-white text-xs font-semibold rounded-control shadow transition-colors mt-2"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Explore Active Cities</span>
        </Link>
      </div>
    );
  }

  if (
    requestedCity &&
    requestedCity.toLowerCase() !== 'all' &&
    spaceCityName &&
    spaceCityName.toLowerCase() !== requestedCity.toLowerCase()
  ) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center space-y-4">
        <div className="w-16 h-16 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center mx-auto border border-amber-200">
          <AlertTriangle className="w-8 h-8" />
        </div>
        <h1 className="text-xl font-bold text-foreground">City Context Mismatch</h1>
        <p className="text-xs text-muted-foreground max-w-md mx-auto">
          This parking space is located in <strong>{spaceCityName}</strong>, not <strong>{requestedCity}</strong>.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <Link
            href={`/search?city=${encodeURIComponent(requestedCity)}`}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-primary text-white text-xs font-semibold rounded-control shadow transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to {requestedCity} Search</span>
          </Link>
          <Link
            href={`/parking/${space.id}?city=${encodeURIComponent(spaceCityName)}`}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-surface-muted border border-border text-foreground text-xs font-semibold rounded-control transition-colors"
          >
            <span>View in {spaceCityName}</span>
          </Link>
        </div>
      </div>
    );
  }

  const [weeklyRules, session] = await Promise.all([
    availabilityRepo.getWeeklyRules(space.id),
    getServerSession(),
  ]);
  const initialSessionRole = hasVerifiedSession(session) ? session.role : null;

  return (
    <SpaceDetailClient
      space={space}
      weeklyRules={weeklyRules}
      initialSessionRole={initialSessionRole}
    />
  );
}
