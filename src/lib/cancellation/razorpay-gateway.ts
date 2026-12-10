import crypto from 'crypto';

export interface RazorpayOrderCreateResult {
  ok: boolean;
  configured: boolean;
  orderId?: string;
  amountPaise?: number;
  currency?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface RazorpayRefundApiResult {
  ok: boolean;
  configured: boolean;
  providerRefundId?: string;
  providerStatus?: 'processed' | 'pending' | 'failed';
  amountPaise?: number;
  errorCode?: string;
  errorMessage?: string;
  raw?: Record<string, unknown>;
}

export function getRazorpayServerCredentials(): {
  keyId: string | null;
  keySecret: string | null;
  webhookSecret: string | null;
  isConfigured: boolean;
} {
  const keyId = (process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || '').trim() || null;
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim() || null;
  const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim() || null;

  return {
    keyId,
    keySecret,
    webhookSecret,
    isConfigured: Boolean(keyId && keySecret),
  };
}

function buildBasicAuthHeader(keyId: string, keySecret: string): string {
  return 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
}

/**
 * Verifies Razorpay Checkout payment signature using timing-safe HMAC-SHA256.
 */
export function verifyRazorpayPaymentSignature(params: {
  orderId: string;
  paymentId: string;
  signature: string;
  secretOverride?: string;
}): { valid: boolean; reason?: string } {
  const secret = (params.secretOverride ?? process.env.RAZORPAY_KEY_SECRET ?? '').trim();
  if (!secret) {
    return { valid: false, reason: 'RAZORPAY_KEY_SECRET is not configured on the server.' };
  }
  if (!params.orderId || !params.paymentId || !params.signature) {
    return { valid: false, reason: 'Missing orderId, paymentId, or signature.' };
  }

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${params.orderId}|${params.paymentId}`)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(params.signature.trim(), 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return { valid: false, reason: 'Invalid Razorpay payment signature.' };
  }

  const valid = crypto.timingSafeEqual(expectedBuf, providedBuf);
  return valid ? { valid: true } : { valid: false, reason: 'Invalid Razorpay payment signature.' };
}

/**
 * Verifies Razorpay Webhook signature using timing-safe HMAC-SHA256 over the raw request body.
 */
export function verifyRazorpayWebhookSignature(params: {
  rawBody: string;
  signature: string | null | undefined;
  secretOverride?: string;
}): { valid: boolean; status: number; error?: string } {
  const secret = (params.secretOverride ?? process.env.RAZORPAY_WEBHOOK_SECRET ?? '').trim();
  if (!secret) {
    return {
      valid: false,
      status: 500,
      error: 'RAZORPAY_WEBHOOK_SECRET is not configured on the server.',
    };
  }
  if (!params.signature || !params.signature.trim()) {
    return {
      valid: false,
      status: 400,
      error: 'Missing x-razorpay-signature header.',
    };
  }

  const expected = crypto
    .createHmac('sha256', secret)
    .update(params.rawBody)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(params.signature.trim(), 'utf8');
  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return {
      valid: false,
      status: 401,
      error: 'Invalid Razorpay webhook signature.',
    };
  }

  return { valid: true, status: 200 };
}

/**
 * Creates an authoritative Razorpay Order via Razorpay Orders REST API.
 */
export async function createRazorpayOrder(params: {
  amountInr: number;
  currency?: string;
  receipt: string;
  notes?: Record<string, string>;
}): Promise<RazorpayOrderCreateResult> {
  const creds = getRazorpayServerCredentials();
  if (!creds.isConfigured || !creds.keyId || !creds.keySecret) {
    return {
      ok: false,
      configured: false,
      errorCode: 'RAZORPAY_NOT_CONFIGURED',
      errorMessage: 'Razorpay API credentials are not configured on the server.',
    };
  }

  const amountPaise = Math.round(Number(params.amountInr) * 100);
  if (!Number.isFinite(amountPaise) || amountPaise < 100) {
    return {
      ok: false,
      configured: true,
      errorCode: 'INVALID_AMOUNT',
      errorMessage: 'Minimum payable amount is ₹1.00 (100 paise).',
    };
  }

  try {
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: buildBasicAuthHeader(creds.keyId, creds.keySecret),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: params.currency || 'INR',
        receipt: params.receipt.slice(0, 40),
        notes: params.notes || {},
      }),
    });

    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json?.id) {
      return {
        ok: false,
        configured: true,
        errorCode: json?.error?.code || `HTTP_${res.status}`,
        errorMessage: json?.error?.description || `Razorpay order creation failed (HTTP ${res.status}).`,
      };
    }

    return {
      ok: true,
      configured: true,
      orderId: String(json.id),
      amountPaise: Number(json.amount || amountPaise),
      currency: String(json.currency || 'INR'),
    };
  } catch (err: any) {
    return {
      ok: false,
      configured: true,
      errorCode: 'RAZORPAY_NETWORK_ERROR',
      errorMessage: err?.message || 'Network error while creating Razorpay order.',
    };
  }
}

export type RazorpayFetchFn = typeof fetch;

/**
 * Initiates a verified refund through Razorpay Refunds API:
 * POST https://api.razorpay.com/v1/payments/{payment_id}/refund
 * Never fabricates a successful refund when credentials are missing or the provider call fails.
 */
export async function createRazorpayRefund(params: {
  razorpayPaymentId: string;
  amountInr: number;
  idempotencyKey: string;
  speed?: 'normal' | 'optimum';
  notes?: Record<string, string>;
  fetchFn?: RazorpayFetchFn;
}): Promise<RazorpayRefundApiResult> {
  const creds = getRazorpayServerCredentials();
  if (!creds.isConfigured || !creds.keyId || !creds.keySecret) {
    return {
      ok: false,
      configured: false,
      providerStatus: 'failed',
      errorCode: 'RAZORPAY_NOT_CONFIGURED',
      errorMessage:
        'Razorpay API credentials (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET) are not configured. Refund retained for manual review / retry.',
    };
  }

  if (!params.razorpayPaymentId || !params.razorpayPaymentId.startsWith('pay_')) {
    return {
      ok: false,
      configured: true,
      providerStatus: 'failed',
      errorCode: 'INVALID_PAYMENT_REFERENCE',
      errorMessage: 'A valid Razorpay payment ID (pay_...) is required to execute a provider refund.',
    };
  }

  const amountPaise = Math.round(Number(params.amountInr) * 100);
  if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
    return {
      ok: false,
      configured: true,
      providerStatus: 'failed',
      errorCode: 'INVALID_REFUND_AMOUNT',
      errorMessage: 'Refund amount must be strictly positive.',
    };
  }

  const doFetch = params.fetchFn || fetch;
  try {
    const res = await doFetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(params.razorpayPaymentId)}/refund`,
      {
        method: 'POST',
        headers: {
          Authorization: buildBasicAuthHeader(creds.keyId, creds.keySecret),
          'Content-Type': 'application/json',
          'X-Razorpay-Idempotency-Key': params.idempotencyKey,
        },
        body: JSON.stringify({
          amount: amountPaise,
          speed: params.speed || 'normal',
          receipt: params.idempotencyKey.slice(0, 40),
          notes: {
            ...(params.notes || {}),
            idempotency_key: params.idempotencyKey,
          },
        }),
      }
    );

    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json?.id) {
      return {
        ok: false,
        configured: true,
        providerStatus: 'failed',
        errorCode: json?.error?.code || `HTTP_${res.status}`,
        errorMessage: json?.error?.description || `Razorpay refund request failed (HTTP ${res.status}).`,
        raw: json,
      };
    }

    const rzpStatus = String(json.status || 'pending').toLowerCase();
    const mappedStatus: 'processed' | 'pending' | 'failed' =
      rzpStatus === 'processed' ? 'processed' : rzpStatus === 'failed' ? 'failed' : 'pending';

    return {
      ok: mappedStatus !== 'failed',
      configured: true,
      providerRefundId: String(json.id),
      providerStatus: mappedStatus,
      amountPaise: Number(json.amount || amountPaise),
      errorCode: mappedStatus === 'failed' ? 'PROVIDER_REFUND_FAILED' : undefined,
      errorMessage: mappedStatus === 'failed' ? 'Razorpay marked this refund as failed.' : undefined,
      raw: json,
    };
  } catch (err: any) {
    return {
      ok: false,
      configured: true,
      providerStatus: 'failed',
      errorCode: 'RAZORPAY_NETWORK_ERROR',
      errorMessage: err?.message || 'Network error while communicating with Razorpay Refunds API.',
    };
  }
}

/**
 * Fetches live refund status from Razorpay Refunds API for reconciliation.
 */
export async function fetchRazorpayRefund(params: {
  providerRefundId: string;
  fetchFn?: RazorpayFetchFn;
}): Promise<RazorpayRefundApiResult> {
  const creds = getRazorpayServerCredentials();
  if (!creds.isConfigured || !creds.keyId || !creds.keySecret) {
    return {
      ok: false,
      configured: false,
      providerStatus: 'failed',
      errorCode: 'RAZORPAY_NOT_CONFIGURED',
      errorMessage: 'Razorpay API credentials are not configured.',
    };
  }

  const doFetch = params.fetchFn || fetch;
  try {
    const res = await doFetch(
      `https://api.razorpay.com/v1/refunds/${encodeURIComponent(params.providerRefundId)}`,
      {
        method: 'GET',
        headers: {
          Authorization: buildBasicAuthHeader(creds.keyId, creds.keySecret),
        },
      }
    );

    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json?.id) {
      return {
        ok: false,
        configured: true,
        providerStatus: 'failed',
        errorCode: json?.error?.code || `HTTP_${res.status}`,
        errorMessage: json?.error?.description || `Failed to fetch Razorpay refund (HTTP ${res.status}).`,
        raw: json,
      };
    }

    const rzpStatus = String(json.status || 'pending').toLowerCase();
    const mappedStatus: 'processed' | 'pending' | 'failed' =
      rzpStatus === 'processed' ? 'processed' : rzpStatus === 'failed' ? 'failed' : 'pending';

    return {
      ok: true,
      configured: true,
      providerRefundId: String(json.id),
      providerStatus: mappedStatus,
      amountPaise: Number(json.amount || 0),
      raw: json,
    };
  } catch (err: any) {
    return {
      ok: false,
      configured: true,
      providerStatus: 'failed',
      errorCode: 'RAZORPAY_NETWORK_ERROR',
      errorMessage: err?.message || 'Network error while polling Razorpay refund.',
    };
  }
}

export interface RazorpayOrderPaymentItem {
  id: string;
  orderId: string;
  status: string;
  captured: boolean;
  amountPaise: number;
  method?: string;
  errorDescription?: string | null;
}

/**
 * Fetches payments attempted against a Razorpay order to reconcile pending extension states.
 */
export async function fetchRazorpayOrderPayments(params: {
  orderId: string;
  fetchFn?: RazorpayFetchFn;
}): Promise<{
  ok: boolean;
  configured: boolean;
  payments: RazorpayOrderPaymentItem[];
  errorMessage?: string;
}> {
  const creds = getRazorpayServerCredentials();
  if (!creds.isConfigured || !creds.keyId || !creds.keySecret) {
    return {
      ok: false,
      configured: false,
      payments: [],
      errorMessage: 'Razorpay API credentials are not configured.',
    };
  }

  if (!params.orderId || !params.orderId.startsWith('order_') || params.orderId.startsWith('order_ext_')) {
    return {
      ok: false,
      configured: true,
      payments: [],
      errorMessage: 'Invalid or non-gateway Razorpay order ID.',
    };
  }

  const doFetch = params.fetchFn || fetch;
  try {
    const res = await doFetch(
      `https://api.razorpay.com/v1/orders/${encodeURIComponent(params.orderId)}/payments`,
      {
        method: 'GET',
        headers: {
          Authorization: buildBasicAuthHeader(creds.keyId, creds.keySecret),
        },
      }
    );

    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        configured: true,
        payments: [],
        errorMessage: json?.error?.description || `Failed to query Razorpay order payments (HTTP ${res.status}).`,
      };
    }

    const items = Array.isArray(json?.items) ? json.items : [];
    return {
      ok: true,
      configured: true,
      payments: items.map((p: any) => ({
        id: String(p.id || ''),
        orderId: String(p.order_id || params.orderId),
        status: String(p.status || '').toLowerCase(),
        captured: Boolean(p.captured),
        amountPaise: Number(p.amount || 0),
        method: p.method ? String(p.method) : undefined,
        errorDescription: p.error_description ? String(p.error_description) : null,
      })),
    };
  } catch (err: any) {
    return {
      ok: false,
      configured: true,
      payments: [],
      errorMessage: err?.message || 'Network error while fetching Razorpay order payments.',
    };
  }
}
