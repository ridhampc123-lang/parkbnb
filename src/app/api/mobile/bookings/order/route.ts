import { NextResponse } from 'next/server';
import {
  acceptCancellationPolicyAction,
  initiateBookingPaymentOrderAction,
} from '@/server/actions/cancellation-actions';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { createQuickBookPaymentOrderAction } from '@/server/actions/quick-book-actions';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const bookingId = String(body.bookingId || '').trim();
    const policyId = String(body.policyId || '').trim();
    const policyVersion = String(body.policyVersion || '').trim();
    const source = body.source === 'quick_book' ? 'quick_book' : 'standard';

    if (!bookingId) {
      return NextResponse.json({ success: false, error: 'bookingId is required.' }, { status: 400 });
    }

    let resolvedPolicyId = policyId;
    let resolvedPolicyVersion = policyVersion;

    if (!resolvedPolicyId && body.accepted !== false) {
      const activePolicy = await cancellationRepo.getActivePolicy(
        source === 'quick_book' ? 'quick_book' : 'standard_parking'
      );
      resolvedPolicyId = activePolicy.id;
      resolvedPolicyVersion = activePolicy.version;
    }

    if (resolvedPolicyId && resolvedPolicyVersion) {
      const policyRes: any = await acceptCancellationPolicyAction({
        bookingId,
        policyId: resolvedPolicyId,
        policyVersion: resolvedPolicyVersion,
        accepted: Boolean(body.accepted ?? true),
        checkoutSessionRef: body.checkoutSessionRef ? String(body.checkoutSessionRef) : undefined,
        bookingSnapshot: body.bookingSnapshot,
      });
      if (policyRes?.error) {
        return NextResponse.json({ success: false, ...policyRes }, { status: 400 });
      }
    }

    const orderRes: any =
      source === 'quick_book'
        ? await createQuickBookPaymentOrderAction({ bookingId })
        : await initiateBookingPaymentOrderAction({ bookingId });

    if (orderRes?.error) {
      const status = orderRes.code === 'HOLD_EXPIRED' ? 409 : 400;
      return NextResponse.json({ success: false, ...orderRes }, { status });
    }

    return NextResponse.json({ success: true, ...orderRes });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to create payment order.' },
      { status: 500 }
    );
  }
}
