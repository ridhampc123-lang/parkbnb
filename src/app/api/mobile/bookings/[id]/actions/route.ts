import { NextResponse } from 'next/server';
import {
  customerCheckInAction,
  resendBookingReceiptEmailAction,
} from '@/server/actions/booking-actions';
import {
  customerConfirmExtensionPaymentAction,
  customerFailExtensionPaymentAction,
  customerInitiateExtensionPaymentAction,
  customerQuoteExtensionAction,
  customerRespondCheckoutAction,
  escalateOverstayDisputeAction,
} from '@/server/actions/overstay-actions';
import {
  submitCustomerCancellationRequestAction,
  withdrawCustomerCancellationRequestAction,
} from '@/server/actions/cancellation-actions';
import { submitReviewAction } from '@/server/actions/review-actions';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: bookingId } = await context.params;
    const body = await request.json().catch(() => ({}));
    const action = String(body.action || '').trim();

    let res: any;

    switch (action) {
      case 'check_in':
        res = await customerCheckInAction(bookingId);
        break;
      case 'checkout':
        res = await customerRespondCheckoutAction({
          bookingId,
          response: body.response === 'leaving' ? 'leaving' : 'left',
        });
        break;
      case 'extend_quote':
        res = await customerQuoteExtensionAction({
          bookingId,
          additionalMinutes: Number(body.additionalMinutes || 30),
        });
        break;
      case 'extend_order':
        res = await customerInitiateExtensionPaymentAction({
          bookingId,
          additionalMinutes: Number(body.additionalMinutes || 30),
        });
        break;
      case 'extend_confirm':
        res = await customerConfirmExtensionPaymentAction({
          extensionId: String(body.extensionId || ''),
          paymentId: String(body.paymentId || body.razorpayPaymentId || ''),
          orderId: body.orderId || body.razorpayOrderId ? String(body.orderId || body.razorpayOrderId) : undefined,
          signature: body.signature || body.razorpaySignature ? String(body.signature || body.razorpaySignature) : undefined,
        });
        break;
      case 'extend_fail':
        res = await customerFailExtensionPaymentAction({
          extensionId: String(body.extensionId || ''),
          reason: body.reason ? String(body.reason) : 'Payment cancelled or failed',
        });
        break;
      case 'cancel_request':
        res = await submitCustomerCancellationRequestAction({
          bookingId,
          reason: String(body.reason || body.reasonCategory || 'other'),
          description: body.description ? String(body.description) : undefined,
        });
        break;
      case 'cancel_withdraw':
        res = await withdrawCustomerCancellationRequestAction(String(body.requestId || ''));
        break;
      case 'review':
        res = await submitReviewAction({
          bookingId,
          rating: Number(body.rating || 5),
          comment: body.comment ? String(body.comment) : undefined,
        });
        break;
      case 'resend_receipt':
        res = await resendBookingReceiptEmailAction(bookingId);
        break;
      case 'escalate_overstay':
        res = await escalateOverstayDisputeAction({
          bookingId,
          reason: String(body.reason || 'Customer requested assistance for overstay.'),
        });
        break;
      default:
        return NextResponse.json({ success: false, error: 'Unsupported booking action.' }, { status: 400 });
    }

    if (res?.error) {
      return NextResponse.json({ success: false, ...res }, { status: 400 });
    }
    return NextResponse.json({ success: true, ...res });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Booking action failed.' },
      { status: 500 }
    );
  }
}
