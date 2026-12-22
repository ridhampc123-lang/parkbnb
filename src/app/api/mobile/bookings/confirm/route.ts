import { NextResponse } from 'next/server';
import { confirmBookingPaymentAction } from '@/server/actions/booking-actions';
import { confirmQuickBookPaymentAction } from '@/server/actions/quick-book-actions';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const bookingId = String(body.bookingId || '').trim();
    const paymentId = String(body.paymentId || '').trim();
    const orderId = body.orderId ? String(body.orderId) : undefined;
    const signature = body.signature ? String(body.signature) : undefined;
    const source = body.source === 'quick_book' ? 'quick_book' : 'standard';

    if (!bookingId || !paymentId) {
      return NextResponse.json(
        { success: false, error: 'bookingId and paymentId are required.' },
        { status: 400 }
      );
    }

    const res: any =
      source === 'quick_book'
        ? await confirmQuickBookPaymentAction({
            bookingId,
            paymentId,
            orderId,
            signature,
          })
        : await confirmBookingPaymentAction({
            bookingId,
            paymentId,
            orderId,
            signature,
            method: body.method ? String(body.method) : 'razorpay',
          });

    if (res?.error) {
      return NextResponse.json({ success: false, ...res }, { status: 400 });
    }

    return NextResponse.json({ success: true, ...res });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to confirm booking payment.' },
      { status: 500 }
    );
  }
}
