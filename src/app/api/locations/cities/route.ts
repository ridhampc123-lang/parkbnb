import { NextResponse } from 'next/server';
import { locationRepo } from '@/lib/location/location-repository';
import { getServerSession } from '@/lib/auth/session';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const stateId = searchParams.get('stateId') || undefined;
    const stateName = searchParams.get('stateName') || undefined;
    const activeOnly = searchParams.get('activeOnly') !== 'false';
    const includeStats = searchParams.get('includeStats') === 'true';
    const search = searchParams.get('q') || searchParams.get('search') || undefined;

    let viewerRole: string | null = null;
    if (includeStats || !activeOnly) {
      const session = await getServerSession();
      viewerRole = session.isAuthenticated ? session.role : null;
    }
    const maintRes = await rejectIfMaintenanceForApi(viewerRole);
    if (maintRes) return maintRes;

    const cities = await locationRepo.getCities({
      stateId,
      stateName,
      activeOnly,
      includeStats,
      search,
    });

    const cacheHeader =
      !includeStats && activeOnly
        ? 'public, s-maxage=60, stale-while-revalidate=300'
        : 'no-store';

    return NextResponse.json(
      { success: true, cities },
      { status: 200, headers: { 'Cache-Control': cacheHeader } }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to load cities' },
      { status: 500 }
    );
  }
}
