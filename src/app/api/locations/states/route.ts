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
    const countryId = searchParams.get('countryId') || undefined;
    const activeOnly = searchParams.get('activeOnly') === 'true';
    const includeStats = searchParams.get('includeStats') === 'true';

    const states = await locationRepo.getStates({
      countryId,
      activeOnly,
      includeStats,
    });

    return NextResponse.json(
      { success: true, states },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to load states' },
      { status: 500 }
    );
  }
}
