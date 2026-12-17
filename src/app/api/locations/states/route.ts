import { NextResponse } from 'next/server';
import { locationRepo } from '@/lib/location/location-repository';
import { getServerSession } from '@/lib/auth/session';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const countryId = searchParams.get('countryId') || undefined;
    const activeOnly = searchParams.get('activeOnly') === 'true';
    const includeStats = searchParams.get('includeStats') === 'true';

    let viewerRole: string | null = null;
    if (includeStats || !activeOnly) {
      const session = await getServerSession();
      viewerRole = session.isAuthenticated ? session.role : null;
    }
    const maintRes = await rejectIfMaintenanceForApi(viewerRole);
    if (maintRes) return maintRes;

    const states = await locationRepo.getStates({
      countryId,
      activeOnly,
      includeStats,
    });

    return NextResponse.json(
      { success: true, states },
      {
        status: 200,
        headers: {
          'Cache-Control':
            !includeStats && activeOnly
              ? 'public, s-maxage=60, stale-while-revalidate=300'
              : 'no-store',
        },
      }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to load states' },
      { status: 500 }
    );
  }
}
