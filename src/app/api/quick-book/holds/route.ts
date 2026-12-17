import { NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth/session';
import { quickBookService } from '@/lib/quick-book/quick-book-service';
import { VehicleType } from '@/types/database';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const holdRateBuckets = new Map<string, number[]>();

function checkUserHoldRateLimit(userId: string): boolean {
  const now = Date.now();
  const prev = (holdRateBuckets.get(userId) || []).filter((ts) => now - ts < 60_000);
  if (prev.length >= 20) {
    holdRateBuckets.set(userId, prev);
    return false;
  }
  prev.push(now);
  holdRateBuckets.set(userId, prev);
  return true;
}

export async function POST(request: Request) {
  try {
    const session = await getServerSession();
    if (!session.isAuthenticated || !session.user) {
      return NextResponse.json(
        { success: false, error: 'Authentication required to hold a Quick Book spot.' },
        { status: 401 }
      );
    }
    if (session.role !== 'customer') {
      return NextResponse.json(
        {
          success: false,
          error:
            session.role === 'provider'
              ? 'Parking Owner (Host) accounts cannot book parking. Please sign in with a Driver / Customer account.'
              : 'Only Driver / Customer accounts can hold a Quick Book spot.',
          code: 'CUSTOMER_ROLE_REQUIRED',
        },
        { status: 403 }
      );
    }
    const maintRes = await rejectIfMaintenanceForApi(session.role);
    if (maintRes) return maintRes;

    if (!checkUserHoldRateLimit(session.user.id)) {
      return NextResponse.json(
        { success: false, error: 'Too many hold attempts. Please wait a few seconds.' },
        { status: 429 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const spaceId = String(body.spaceId || '').trim();
    if (!spaceId) {
      return NextResponse.json({ success: false, error: 'spaceId is required.' }, { status: 400 });
    }

    const durationMinutes = Number(body.durationMinutes || 60);
    const startMs = body.startTime ? new Date(body.startTime).getTime() : Date.now();
    const endMs = body.endTime
      ? new Date(body.endTime).getTime()
      : startMs + Math.max(15, isNaN(durationMinutes) ? 60 : durationMinutes) * 60_000;

    if (isNaN(startMs) || isNaN(endMs) || endMs <= startMs) {
      return NextResponse.json({ success: false, error: 'Invalid startTime or endTime.' }, { status: 400 });
    }

    const res = await quickBookService.initiateQuickBookHold({
      spaceId,
      customerId: session.user.id,
      customerEmail: session.profile?.email || null,
      customerName: session.profile?.full_name || null,
      vehicleId: body.vehicleId ? String(body.vehicleId) : undefined,
      vehiclePlate: body.vehiclePlate ? String(body.vehiclePlate) : undefined,
      vehicleType: body.vehicleType ? (String(body.vehicleType) as VehicleType) : undefined,
      startTime: new Date(startMs).toISOString(),
      endTime: new Date(endMs).toISOString(),
      idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : undefined,
    });

    if (!res.success) {
      return NextResponse.json(
        { success: false, error: res.error, reasonCode: res.reasonCode },
        { status: res.reasonCode === 'HOLD_CONFLICT' ? 409 : 400 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        bookingId: res.bookingId,
        bookingRef: res.bookingRef,
        hold: res.hold,
        pricing: res.pricing,
        quoteId: res.quoteId,
        vehicle: res.vehicle,
      },
      { status: 201, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to initiate Quick Book hold.' },
      { status: 500 }
    );
  }
}
