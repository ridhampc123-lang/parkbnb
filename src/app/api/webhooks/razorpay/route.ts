import { NextRequest, NextResponse } from 'next/server';
import { processRazorpayWebhookEvent } from '@/lib/overstay/razorpay-webhook-processor';
import { verifyRazorpayWebhookSignature } from '@/lib/cancellation/razorpay-gateway';

export const dynamic = 'force-dynamic';

/**
 * Razorpay Webhook Handler
 * Verifies raw-body timing-safe HMAC-SHA256 signature and dispatches idempotently
 * for bookings, extensions, duplicate payments, and refund lifecycle updates.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const signature = req.headers.get('x-razorpay-signature');

    const verification = verifyRazorpayWebhookSignature({ rawBody, signature });
    if (!verification.valid) {
      return NextResponse.json({ error: verification.error || 'Unauthorized webhook signature' }, { status: verification.status });
    }

    const payload = JSON.parse(rawBody);
    const result = await processRazorpayWebhookEvent(payload);

    return NextResponse.json({ ...result, received: true });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
