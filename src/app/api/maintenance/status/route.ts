import { NextResponse } from 'next/server';
import { getMaintenanceState } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function GET() {
  const state = await getMaintenanceState(true);

  return NextResponse.json(
    {
      maintenanceMode: state.enabled,
      supportHotline: state.supportHotline,
      supportEmail: state.supportEmail,
      timestamp: new Date().toISOString(),
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      },
    }
  );
}
