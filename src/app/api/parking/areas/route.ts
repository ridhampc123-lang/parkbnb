import { NextResponse } from 'next/server';
import { locationRepo } from '@/lib/location/location-repository';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const maintRes = await rejectIfMaintenanceForApi();
    if (maintRes) return maintRes;
    const { searchParams } = new URL(request.url);
    const cityId = searchParams.get('cityId') || undefined;
    const cityName = searchParams.get('cityName') || undefined;

    if (!cityId && !cityName) {
      return NextResponse.json(
        { success: false, error: 'cityId or cityName is required.' },
        { status: 400 }
      );
    }

    const localities = await locationRepo.getLocalities({
      cityId,
      cityName,
      activeOnly: true,
    });

    return NextResponse.json(
      { success: true, areas: localities },
      { status: 200, headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300' } }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to load areas' },
      { status: 500 }
    );
  }
}
