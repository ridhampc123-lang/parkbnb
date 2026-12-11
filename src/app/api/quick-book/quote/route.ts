import { NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { quickBookService } from '@/lib/quick-book/quick-book-service';
import { VehicleType } from '@/types/database';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function POST(request: Request) {
  try {
    const maintRes = await rejectIfMaintenanceForApi();
    if (maintRes) return maintRes;
    const body = await request.json().catch(() => ({}));
    const spaceId = String(body.spaceId || '').trim();
    if (!spaceId) {
      return NextResponse.json({ success: false, error: 'spaceId is required.' }, { status: 400 });
    }

    const space = await repository.getSpaceById(spaceId);
    if (!space || space.status !== 'approved' || !space.is_active) {
      return NextResponse.json({ success: false, error: 'Parking space not found or unavailable.' }, { status: 404 });
    }

    const durationMinutes = Number(body.durationMinutes || 60);
    const startMs = body.startTime ? new Date(body.startTime).getTime() : Date.now();
    const endMs = body.endTime
      ? new Date(body.endTime).getTime()
      : startMs + Math.max(15, isNaN(durationMinutes) ? 60 : durationMinutes) * 60_000;

    if (isNaN(startMs) || isNaN(endMs) || endMs <= startMs) {
      return NextResponse.json({ success: false, error: 'Invalid startTime or endTime.' }, { status: 400 });
    }

    const startTime = new Date(startMs).toISOString();
    const endTime = new Date(endMs).toISOString();
    const vehicleType = body.vehicleType ? (String(body.vehicleType) as VehicleType) : undefined;

    let sessionUserId: string | undefined;
    try {
      const session = await getServerSession();
      if (session.isAuthenticated && session.user) {
        sessionUserId = session.user.id;
      }
    } catch {
      // Optional auth for preview quote; required for persistent quote
    }

    const persistQuote = Boolean(body.persistQuote && sessionUserId);
    const evaluation = await availabilityRepo.evaluateSpace(spaceId, startTime, endTime, {
      excludingCustomerId: sessionUserId,
      vehicleType,
      isQuickBook: true,
    });

    const settings = await quickBookService.getListingSettings(space);
    const quoteRes = await quickBookService.calculateAuthoritativeQuote({
      space,
      startTime,
      endTime,
      customerId: sessionUserId,
      persistQuote,
    });

    return NextResponse.json(
      {
        success: true,
        available: evaluation.available,
        reasonCode: evaluation.reasonCode,
        customerMessage: evaluation.customerMessage,
        totalCapacity: space.total_capacity || 1,
        settings,
        pricing: quoteRes.pricing,
        quote: quoteRes.quote || null,
        startTime,
        endTime,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to calculate quote.' },
      { status: 500 }
    );
  }
}
