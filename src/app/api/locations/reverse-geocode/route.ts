import { NextResponse } from 'next/server';
import { locationRepo } from '@/lib/location/location-repository';
import { reverseGeocodeCoordinates } from '@/lib/location/geocoding';
import { getServerSession } from '@/lib/auth/session';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const session = await getServerSession();
    const maintRes = await rejectIfMaintenanceForApi(session.isAuthenticated ? session.role : null);
    if (maintRes) return maintRes;
    const body = await request.json();
    const lat = Number(body?.lat);
    const lng = Number(body?.lng);

    if (isNaN(lat) || isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return NextResponse.json(
        { success: false, error: 'Valid latitude and longitude coordinates are required.' },
        { status: 400 }
      );
    }

    const activeCities = await locationRepo.getCities({ activeOnly: true });
    const result = await reverseGeocodeCoordinates(lat, lng, activeCities);

    if (!result.success) {
      return NextResponse.json(
        {
          success: false,
          isSupportedCity: false,
          error: result.error || 'Could not resolve your GPS coordinates to an active city.',
        },
        { status: 422 }
      );
    }

    return NextResponse.json(result, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Reverse geocoding failed.' },
      { status: 500 }
    );
  }
}
