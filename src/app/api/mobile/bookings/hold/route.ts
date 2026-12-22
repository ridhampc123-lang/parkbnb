import { NextResponse } from 'next/server';
import { initiateBookingHoldAction } from '@/server/actions/booking-actions';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const res: any = await initiateBookingHoldAction({
      spaceId: String(body.spaceId || ''),
      vehicleId: body.vehicleId ? String(body.vehicleId) : undefined,
      vehiclePlate: body.vehiclePlate ? String(body.vehiclePlate) : undefined,
      vehicleType: body.vehicleType,
      startTime: String(body.startTime || ''),
      endTime: String(body.endTime || ''),
    });

    if (res?.error) {
      const status = res.code === 'CUSTOMER_ROLE_REQUIRED' ? 403 : 400;
      return NextResponse.json({ success: false, ...res }, { status });
    }
    return NextResponse.json({ success: true, ...res }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to initiate booking hold.' },
      { status: 500 }
    );
  }
}
