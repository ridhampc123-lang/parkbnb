import { NextResponse } from 'next/server';
import { locationRepo } from '@/lib/location/location-repository';
import { getServerSession } from '@/lib/auth/session';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const activeOnly = searchParams.get('activeOnly') !== 'false';
    let viewerRole: string | null = null;
    if (!activeOnly) {
      const session = await getServerSession();
      viewerRole = session.isAuthenticated ? session.role : null;
    }
    const maintRes = await rejectIfMaintenanceForApi(viewerRole);
    if (maintRes) return maintRes;
    const countries = await locationRepo.getCountries(activeOnly);
    return NextResponse.json(
      { success: true, countries },
      {
        status: 200,
        headers: {
          'Cache-Control': activeOnly
            ? 'public, s-maxage=120, stale-while-revalidate=600'
            : 'no-store',
        },
      }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to load countries' },
      { status: 500 }
    );
  }
}
