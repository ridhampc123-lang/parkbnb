import { NextResponse } from 'next/server';
import { releaseBookingHoldOnFailureAction } from '@/server/actions/booking-actions';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const bookingId = String(body.bookingId || '').trim();
    const reason = body.reason ? String(body.reason) : 'customer_cancelled_checkout';
    if (!bookingId) {
      return NextResponse.json({ success: false, error: 'bookingId is required.' }, { status: 400 });
    }
    const res: any = await releaseBookingHoldOnFailureAction({ bookingId, reason });
    if (res?.error) {
      return NextResponse.json({ success: false, ...res }, { status: 400 });
    }
    return NextResponse.json({ success: true, ...res });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to release booking hold.' },
      { status: 500 }
    );
  }
}
