import { NextResponse } from 'next/server';
import { locationRepo } from '@/lib/location/location-repository';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { VehicleType } from '@/types/database';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request: Request) {
  try {
    const maintRes = await rejectIfMaintenanceForApi();
    if (maintRes) return maintRes;
    const { searchParams } = new URL(request.url);
    const lat = Number(searchParams.get('lat'));
    const lng = Number(searchParams.get('lng'));
    const radiusKm = Math.min(Number(searchParams.get('radiusKm') || 25), 50);
    const cityId = searchParams.get('cityId') || undefined;
    const cityName = searchParams.get('cityName') || undefined;
    const vehicleType = (searchParams.get('vehicleType') || undefined) as VehicleType | undefined;
    const startTime = searchParams.get('startTime') || undefined;
    const endTime = searchParams.get('endTime') || undefined;
    const requireAvailable = searchParams.get('requireAvailable') !== 'false';
    const limit = Math.min(Number(searchParams.get('limit') || 30), 100);
    const offset = Math.max(Number(searchParams.get('offset') || 0), 0);

    if (isNaN(lat) || isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return NextResponse.json(
        { success: false, error: 'Valid lat and lng query parameters are required.' },
        { status: 400 }
      );
    }

    const { spaces, city } = await locationRepo.searchApprovedSpacesStrict({
      cityId: cityId && cityId !== 'all' ? cityId : undefined,
      cityName: cityName && cityName !== 'all' ? cityName : undefined,
      vehicleType: vehicleType && (vehicleType as string) !== 'all' ? vehicleType : undefined,
      lat,
      lng,
      radiusKm,
      limit: 200,
      offset: 0,
    });

    let eligible = spaces.filter(
      (s) => s.availability_status !== 'closed' && s.admin_availability_override !== 'force_closed'
    );

    let availabilityMap: Record<string, { available: boolean; reasonCode?: string; message?: string }> = {};
    if (startTime && endTime && eligible.length > 0) {
      availabilityMap = await availabilityRepo.evaluateBatchSpaces(
        eligible.map((s) => s.id),
        startTime,
        endTime,
        vehicleType && (vehicleType as string) !== 'all' ? vehicleType : undefined
      );
      if (requireAvailable) {
        eligible = eligible.filter((s) => availabilityMap[s.id]?.available !== false);
      }
    }

    const finalTotal = eligible.length;
    const paginated = eligible.slice(offset, offset + limit);

    return NextResponse.json(
      {
        success: true,
        city: city || null,
        total: finalTotal,
        count: paginated.length,
        radiusKm,
        spaces: paginated,
        availabilityMap,
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Nearby search failed', spaces: [] },
      { status: 500 }
    );
  }
}
