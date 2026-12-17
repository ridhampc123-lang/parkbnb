import { NextResponse } from 'next/server';
import { locationRepo } from '@/lib/location/location-repository';
import { getServerSession } from '@/lib/auth/session';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const cityId = searchParams.get('cityId') || undefined;
    const cityName = searchParams.get('cityName') || undefined;
    const activeOnly = searchParams.get('activeOnly') !== 'false';
    const query = searchParams.get('q') || undefined;

    let viewerRole: string | null = null;
    if (!activeOnly) {
      const session = await getServerSession();
      viewerRole = session.isAuthenticated ? session.role : null;
    }
    const maintRes = await rejectIfMaintenanceForApi(viewerRole);
    if (maintRes) return maintRes;

    if (!cityId && !cityName) {
      return NextResponse.json(
        { success: false, error: 'cityId or cityName parameter is required to scope localities.' },
        { status: 400 }
      );
    }

    const localities = await locationRepo.getLocalities({
      cityId,
      cityName,
      activeOnly,
      query,
    });

    return NextResponse.json(
      { success: true, localities },
      {
        status: 200,
        headers: {
          'Cache-Control': activeOnly
            ? 'public, s-maxage=60, stale-while-revalidate=300'
            : 'no-store',
        },
      }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to load localities' },
      { status: 500 }
    );
  }
}
