import { NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth/session';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { DEFAULT_PARKING_TIMEZONE, getLocalPartsInTimezone } from '@/lib/availability/timezone';
import { VehicleType } from '@/types/database';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const maintRes = await rejectIfMaintenanceForApi();
    if (maintRes) return maintRes;
    const { searchParams } = new URL(request.url);
    const spaceId = searchParams.get('spaceId') || '';
    const startTime = searchParams.get('startTime') || '';
    const endTime = searchParams.get('endTime') || '';
    const vehicleType = (searchParams.get('vehicleType') || undefined) as VehicleType | undefined;

    if (!spaceId || !startTime || !endTime) {
      return NextResponse.json(
        { available: false, error: 'spaceId, startTime, and endTime query parameters are required.' },
        { status: 400 }
      );
    }

    const session = await getServerSession();
    const excludingCustomerId = session.isAuthenticated && session.user ? session.user.id : undefined;

    const startMs = new Date(startTime).getTime();
    const initialDateStr = !isNaN(startMs)
      ? getLocalPartsInTimezone(startMs, DEFAULT_PARKING_TIMEZONE).dateStr
      : startTime.slice(0, 10);

    const [evaluation, initialBusyIntervals] = await Promise.all([
      availabilityRepo.evaluateSpace(spaceId, startTime, endTime, {
        excludingCustomerId,
        vehicleType,
      }),
      availabilityRepo.getPublicBusyIntervals(spaceId, initialDateStr),
    ]);

    const resolvedDateStr = !isNaN(startMs)
      ? getLocalPartsInTimezone(startMs, evaluation.timezone || DEFAULT_PARKING_TIMEZONE).dateStr
      : startTime.slice(0, 10);
    const busyIntervals =
      resolvedDateStr === initialDateStr
        ? initialBusyIntervals
        : await availabilityRepo.getPublicBusyIntervals(spaceId, resolvedDateStr);

    return NextResponse.json(
      {
        available: evaluation.available,
        reasonCode: evaluation.reasonCode,
        message: evaluation.customerMessage,
        busyIntervals,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: any) {
    return NextResponse.json(
      { available: false, error: error?.message || 'Failed to check availability' },
      { status: 500 }
    );
  }
}
