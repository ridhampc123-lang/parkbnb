import { NextResponse } from 'next/server';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { VehicleType } from '@/types/database';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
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

    const evaluation = await availabilityRepo.evaluateSpace(spaceId, startTime, endTime, { vehicleType });
    const busyIntervals = await availabilityRepo.getPublicBusyIntervals(spaceId, startTime.slice(0, 10));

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
