import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getServerSession } from '@/lib/auth/session';
import { locationRepo } from '@/lib/location/location-repository';
import { repository } from '@/lib/db/supabase-repository';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const session = await getServerSession();
    const maintRes = await rejectIfMaintenanceForApi(session.isAuthenticated ? session.role : null);
    if (maintRes) return maintRes;
    const cookieStore = await cookies();
    const cityId = cookieStore.get('parkbnb_city_id')?.value || null;
    const cityName = cookieStore.get('parkbnb_city_name')?.value || null;

    let activeCity = null;
    const activeCities = await locationRepo.getCities({ activeOnly: true });

    if (cityId) {
      activeCity = activeCities.find((c) => c.id === cityId) || null;
    } else if (cityName) {
      activeCity = activeCities.find((c) => c.name.toLowerCase() === cityName.toLowerCase()) || null;
    }

    // Check logged-in profile preference if cookie not set
    if (!activeCity) {
      const session = await getServerSession();
      if (session.isAuthenticated && session.profile) {
        const pCityId = session.profile.preferred_city_id;
        const pCityName = session.profile.preferred_city;
        if (pCityId) {
          activeCity = activeCities.find((c) => c.id === pCityId) || null;
        } else if (pCityName) {
          activeCity = activeCities.find((c) => c.name.toLowerCase() === pCityName.toLowerCase()) || null;
        }
      }
    }

    const wasDeactivated = Boolean((cityId || cityName) && !activeCity);

    return NextResponse.json(
      {
        success: true,
        selectedCity: activeCity,
        wasDeactivated,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to read city preference' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const session = await getServerSession();
    const maintRes = await rejectIfMaintenanceForApi(session.isAuthenticated ? session.role : null);
    if (maintRes) return maintRes;
    const body = await request.json();
    const cityId = body?.cityId as string | undefined;
    const cityName = body?.cityName as string | undefined;

    if (!cityId && !cityName) {
      return NextResponse.json({ success: false, error: 'cityId or cityName is required.' }, { status: 400 });
    }

    const activeCities = await locationRepo.getCities({ activeOnly: true });
    const city = cityId
      ? activeCities.find((c) => c.id === cityId)
      : activeCities.find((c) => c.name.toLowerCase() === cityName!.trim().toLowerCase());

    if (!city) {
      return NextResponse.json(
        { success: false, error: 'Selected city is inactive or not available.' },
        { status: 400 }
      );
    }

    const cookieStore = await cookies();
    cookieStore.set('parkbnb_city_id', city.id, {
      httpOnly: false,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 90,
    });
    cookieStore.set('parkbnb_city_name', city.name, {
      httpOnly: false,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 90,
    });

    // Sync to profile if authenticated
    if (session.isAuthenticated && session.user) {
      await repository.updatePreferredCity(session.user.id, city.id, city.name);
    }

    return NextResponse.json(
      { success: true, selectedCity: city },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to save city preference' },
      { status: 500 }
    );
  }
}
