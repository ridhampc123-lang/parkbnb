import { NextResponse } from 'next/server';
import { locationRepo } from '@/lib/location/location-repository';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { matchesSpaceSearch } from '@/lib/search/search-normalizer';
import { VehicleType } from '@/types/database';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request: Request) {
  try {
    const maintRes = await rejectIfMaintenanceForApi();
    if (maintRes) return maintRes;
    const { searchParams } = new URL(request.url);
    const cityId = searchParams.get('cityId') || undefined;
    const cityName = searchParams.get('cityName') || searchParams.get('city') || undefined;
    const q = (searchParams.get('q') || searchParams.get('destination') || '').trim();
    const locality = (searchParams.get('locality') || '').trim();
    const vehicleType = (searchParams.get('vehicleType') || undefined) as VehicleType | undefined;
    const latStr = searchParams.get('lat');
    const lngStr = searchParams.get('lng');
    const radiusStr = searchParams.get('radiusKm');
    const startTime = searchParams.get('startTime') || undefined;
    const endTime = searchParams.get('endTime') || undefined;
    const requireAvailable = searchParams.get('requireAvailable') !== 'false';
    const limit = Math.min(Number(searchParams.get('limit') || 50), 100);
    const offset = Math.max(Number(searchParams.get('offset') || 0), 0);

    const lat = latStr ? Number(latStr) : undefined;
    const lng = lngStr ? Number(lngStr) : undefined;
    const radiusKm = radiusStr ? Number(radiusStr) : undefined;

    if (cityName && cityName.toLowerCase() === 'all') {
      // Allow all-active discovery ONLY when explicitly un-scoped; otherwise isolate
    }

    const { spaces, total, city } = await locationRepo.searchApprovedSpacesStrict({
      cityId: cityId && cityId !== 'all' ? cityId : undefined,
      cityName: cityName && cityName !== 'all' ? cityName : undefined,
      vehicleType: vehicleType && (vehicleType as string) !== 'all' ? vehicleType : undefined,
      lat,
      lng,
      radiusKm,
      limit: 200,
      offset: 0,
    });

    // Always exclude listings explicitly closed by owner or admin override in discovery/search
    let filtered = spaces.filter(
      (s) => s.availability_status !== 'closed' && s.admin_availability_override !== 'force_closed'
    );

    if (locality) {
      filtered = filtered.filter((s) => matchesSpaceSearch(s, locality));
    }

    if (q) {
      filtered = filtered.filter((s) => matchesSpaceSearch(s, q));
    }

    let availabilityMap: Record<string, { available: boolean; reasonCode?: string; message?: string }> = {};
    if (startTime && endTime && filtered.length > 0) {
      availabilityMap = await availabilityRepo.evaluateBatchSpaces(
        filtered.map((s) => s.id),
        startTime,
        endTime,
        vehicleType && (vehicleType as string) !== 'all' ? vehicleType : undefined
      );
      if (requireAvailable) {
        filtered = filtered.filter((s) => availabilityMap[s.id]?.available !== false);
      }
    }

    const finalTotal = filtered.length;
    const paginated = filtered.slice(offset, offset + limit);

    return NextResponse.json(
      {
        success: true,
        city: city || null,
        total: finalTotal,
        count: paginated.length,
        spaces: paginated,
        availabilityMap,
        timestamp: new Date().toISOString(),
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
        },
      }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Parking search failed', spaces: [] },
      { status: 500 }
    );
  }
}
