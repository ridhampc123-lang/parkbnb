import { NextResponse } from 'next/server';
import { locationRepo } from '@/lib/location/location-repository';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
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
