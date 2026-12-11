import { NextResponse } from 'next/server';
import { locationRepo } from '@/lib/location/location-repository';
import { getServerSession } from '@/lib/auth/session';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const session = await getServerSession();
    const maintRes = await rejectIfMaintenanceForApi(session.isAuthenticated ? session.role : null);
    if (maintRes) return maintRes;
    const { searchParams } = new URL(request.url);
    const activeOnly = searchParams.get('activeOnly') !== 'false';
    const countries = await locationRepo.getCountries(activeOnly);
    return NextResponse.json(
      { success: true, countries },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to load countries' },
      { status: 500 }
    );
  }
}
