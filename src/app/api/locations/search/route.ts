import { NextResponse } from 'next/server';
import { locationRepo } from '@/lib/location/location-repository';
import { matchesSpaceSearch } from '@/lib/search/search-normalizer';
import { getServerSession } from '@/lib/auth/session';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const session = await getServerSession();
    const maintRes = await rejectIfMaintenanceForApi(session.isAuthenticated ? session.role : null);
    if (maintRes) return maintRes;
    const { searchParams } = new URL(request.url);
    const q = (searchParams.get('q') || '').trim();
    const cityId = searchParams.get('cityId') || undefined;
    const cityName = searchParams.get('cityName') || undefined;

    const activeCities = await locationRepo.getCities({ activeOnly: true });

    // If scoped to a selected city, ONLY return localities & matching spaces inside that city
    if (cityId || cityName) {
      const targetCity = cityId
        ? activeCities.find((c) => c.id === cityId)
        : activeCities.find((c) => c.name.toLowerCase() === cityName!.toLowerCase());

      if (!targetCity) {
        return NextResponse.json(
          { success: true, cities: [], localities: [], landmarks: [] },
          { status: 200, headers: { 'Cache-Control': 'no-store' } }
        );
      }

      const localities = await locationRepo.getLocalities({
        cityId: targetCity.id,
        activeOnly: true,
        query: q || undefined,
      });

      // Also fetch actual active properties/spaces in this city to extract real localities/landmarks
      const { spaces } = await locationRepo.searchApprovedSpacesStrict({
        cityId: targetCity.id,
        limit: 50,
      });

      const landmarkSuggestions: { label: string; area: string; city: string; state: string; spaceId?: string }[] = [];
      const seenLabels = new Set<string>(localities.map((l) => l.name.toLowerCase()));

      for (const s of spaces) {
        if (q && !matchesSpaceSearch(s, q)) continue;
        const areaName = s.property?.area?.trim();
        if (areaName && !seenLabels.has(areaName.toLowerCase())) {
          seenLabels.add(areaName.toLowerCase());
          landmarkSuggestions.push({
            label: areaName,
            area: areaName,
            city: targetCity.name,
            state: targetCity.stateName,
          });
        }
        const lm = s.property?.landmark?.trim();
        if (lm && !seenLabels.has(lm.toLowerCase())) {
          seenLabels.add(lm.toLowerCase());
          landmarkSuggestions.push({
            label: lm,
            area: areaName || targetCity.name,
            city: targetCity.name,
            state: targetCity.stateName,
            spaceId: s.id,
          });
        }
      }

      return NextResponse.json(
        {
          success: true,
          city: targetCity,
          localities: localities.slice(0, 12),
          suggestions: landmarkSuggestions.slice(0, 8),
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // Global city autocomplete when no city selected yet
    const matchedCities = q
      ? activeCities.filter(
          (c) =>
            c.name.toLowerCase().includes(q.toLowerCase()) ||
            c.stateName.toLowerCase().includes(q.toLowerCase())
        )
      : activeCities;

    return NextResponse.json(
      {
        success: true,
        cities: matchedCities.slice(0, 15),
        localities: [],
        suggestions: [],
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Location search failed' },
      { status: 500 }
    );
  }
}
