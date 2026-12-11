import { NextResponse } from 'next/server';
import { locationRepo } from '@/lib/location/location-repository';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';

export async function GET(request: Request) {
  try {
    const maintRes = await rejectIfMaintenanceForApi();
    if (maintRes) return maintRes;
    const { searchParams } = new URL(request.url);
    const cityId = searchParams.get('cityId') || undefined;
    const cityName = searchParams.get('cityName') || searchParams.get('city') || undefined;

    const { spaces, total, city } = await locationRepo.searchApprovedSpacesStrict({
      cityId: cityId && cityId !== 'all' ? cityId : undefined,
      cityName: cityName && cityName !== 'all' ? cityName : undefined,
      limit: 100,
    });

    return NextResponse.json(
      {
        success: true,
        city: city || null,
        count: total,
        spaces,
        timestamp: new Date().toISOString(),
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
          'Pragma': 'no-cache',
          'Expires': '0',
        },
      }
    );
  } catch (error: any) {
    console.error('Failed to fetch live approved spaces:', error);
    return NextResponse.json(
      {
        success: false,
        error: error?.message || 'Failed to fetch live spaces',
        spaces: [],
      },
      { status: 500 }
    );
  }
}
