import {
  getRazorpayServerCredentials,
  RazorpayFetchFn,
} from '@/lib/cancellation/razorpay-gateway';
import { RouteOnboardingStatus } from '@/types/database';

export interface RazorpayRouteConfig {
  keyId: string | null;
  keySecret: string | null;
  webhookSecret: string | null;
  isConfigured: boolean;
  routeEnabled: boolean;
  mode: 'live' | 'test' | 'unconfigured';
}

export function getRazorpayRouteConfig(): RazorpayRouteConfig {
  const base = getRazorpayServerCredentials();
  const routeFlag = String(process.env.RAZORPAY_ROUTE_ENABLED || '').trim().toLowerCase();
  const routeEnabled = routeFlag === 'true' || routeFlag === '1';
  const mode: 'live' | 'test' | 'unconfigured' = !base.keyId
    ? 'unconfigured'
    : base.keyId.startsWith('rzp_live_')
      ? 'live'
      : 'test';

  return {
    ...base,
    routeEnabled,
    mode,
  };
}

function buildBasicAuthHeader(keyId: string, keySecret: string): string {
  return 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
}

function createTimeoutSignal(timeoutMs = 15_000): AbortSignal | undefined {
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(timeoutMs);
    }
  } catch {}
  return undefined;
}

async function fetchWithRetry(
  doFetch: RazorpayFetchFn,
  url: string,
  init: RequestInit,
  maxAttempts = 3
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await doFetch(url, {
        ...init,
        signal: init.signal || createTimeoutSignal(),
      });
      if (![429, 502, 503, 504].includes(res.status) || attempt === maxAttempts) {
        return res;
      }
    } catch (err) {
      lastErr = err;
      if (attempt === maxAttempts) {
        throw err;
      }
    }
    await new Promise((r) => setTimeout(r, 25 * attempt));
  }
  throw lastErr instanceof Error ? lastErr : new Error('Razorpay request failed after retries.');
}

/**
 * Maps Razorpay Linked Account / Route Product status values to ParkXora's canonical statuses.
 * Razorpay v2 Account / Product APIs return statuses such as:
 *   created, activated, needs_clarification, under_review, rejected, suspended, requested
 */
export function mapRazorpayStatusToParkXora(params: {
  accountStatus?: string | null;
  productActivationStatus?: string | null;
  hasLinkedAccountId?: boolean;
}): RouteOnboardingStatus {
  const prod = String(params.productActivationStatus || '').trim().toLowerCase();
  const acc = String(params.accountStatus || '').trim().toLowerCase();

  if (acc === 'suspended' || prod === 'suspended') return 'SUSPENDED';
  if (acc === 'rejected' || prod === 'rejected') return 'REJECTED';
  if (prod === 'activated' || prod === 'active') {
    return acc === 'suspended' ? 'SUSPENDED' : 'ACTIVE';
  }
  if (prod === 'needs_clarification' || acc === 'needs_clarification') return 'NEEDS_INFORMATION';
  if (prod === 'under_review' || acc === 'under_review') return 'UNDER_REVIEW';
  if (prod === 'requested' || prod === 'pending' || acc === 'created' || acc === 'activated') {
    return 'PENDING';
  }
  if (params.hasLinkedAccountId) return 'PENDING';
  return 'NOT_STARTED';
}

export interface RazorpayPaymentEntity {
  id: string;
  order_id: string | null;
  amount: number;
  currency: string;
  status: string;
  captured: boolean;
  method?: string;
  fee?: number | null;
  tax?: number | null;
  error_code?: string | null;
  error_description?: string | null;
  notes?: Record<string, string>;
}

/**
 * Fetches authoritative Razorpay Payment entity: GET /v1/payments/:id
 */
export async function fetchRazorpayPayment(params: {
  paymentId: string;
  fetchFn?: RazorpayFetchFn;
}): Promise<{
  ok: boolean;
  configured: boolean;
  payment?: RazorpayPaymentEntity;
  errorCode?: string;
  errorMessage?: string;
}> {
  const cfg = getRazorpayRouteConfig();
  if (!cfg.isConfigured || !cfg.keyId || !cfg.keySecret) {
    return {
      ok: false,
      configured: false,
      errorCode: 'RAZORPAY_NOT_CONFIGURED',
      errorMessage: 'Razorpay credentials are not configured on the server.',
    };
  }

  const doFetch = params.fetchFn || fetch;
  try {
    const res = await doFetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(params.paymentId)}`,
      {
        method: 'GET',
        headers: {
          Authorization: buildBasicAuthHeader(cfg.keyId, cfg.keySecret),
        },
        signal: createTimeoutSignal(),
      }
    );
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json?.id) {
      return {
        ok: false,
        configured: true,
        errorCode: json?.error?.code || `HTTP_${res.status}`,
        errorMessage: json?.error?.description || `Failed to fetch Razorpay payment (HTTP ${res.status}).`,
      };
    }

    return {
      ok: true,
      configured: true,
      payment: {
        id: String(json.id),
        order_id: json.order_id ? String(json.order_id) : null,
        amount: Number(json.amount || 0),
        currency: String(json.currency || 'INR'),
        status: String(json.status || '').toLowerCase(),
        captured: Boolean(json.captured),
        method: json.method ? String(json.method) : undefined,
        fee: json.fee !== null && json.fee !== undefined ? Number(json.fee) : null,
        tax: json.tax !== null && json.tax !== undefined ? Number(json.tax) : null,
        error_code: json.error_code || null,
        error_description: json.error_description || null,
        notes: json.notes || {},
      },
    };
  } catch (err: any) {
    return {
      ok: false,
      configured: true,
      errorCode: 'RAZORPAY_NETWORK_ERROR',
      errorMessage: err?.message || 'Network error while fetching Razorpay payment.',
    };
  }
}

export interface CreateLinkedAccountInput {
  ownerId: string;
  email: string;
  phone: string;
  legalBusinessName: string;
  businessType:
    | 'individual'
    | 'proprietorship'
    | 'partnership'
    | 'private_limited'
    | 'public_limited'
    | 'llp'
    | 'trust'
    | 'society'
    | 'not_yet_registered';
  contactName: string;
  referenceId: string;
  street1: string;
  street2?: string;
  city: string;
  state: string;
  postalCode: string;
  pan?: string | null;
  gst?: string | null;
  bankAccountNumber?: string | null;
  bankIfscCode?: string | null;
  beneficiaryName?: string | null;
}

export interface LinkedAccountApiResult {
  ok: boolean;
  configured: boolean;
  routeEnabled: boolean;
  accountId?: string;
  productId?: string;
  onboardingStatus: RouteOnboardingStatus;
  activationStatus: RouteOnboardingStatus;
  rawStatus?: string;
  requirementsPending?: Array<Record<string, unknown>>;
  tncAccepted?: boolean;
  errorCode?: string;
  errorMessage?: string;
  routeApprovalBlocked?: boolean;
}

/**
 * Creates a Razorpay Route Linked Account via POST /v2/accounts,
 * requests the Route product via POST /v2/accounts/:id/products,
 * and configures settlement bank details if provided via PATCH /v2/accounts/:id/products/:prodId.
 */
export async function onboardRazorpayLinkedAccount(
  input: CreateLinkedAccountInput,
  fetchFn?: RazorpayFetchFn
): Promise<LinkedAccountApiResult> {
  const cfg = getRazorpayRouteConfig();
  if (!cfg.isConfigured || !cfg.keyId || !cfg.keySecret) {
    return {
      ok: false,
      configured: false,
      routeEnabled: cfg.routeEnabled,
      onboardingStatus: 'NOT_STARTED',
      activationStatus: 'NOT_STARTED',
      errorCode: 'RAZORPAY_NOT_CONFIGURED',
      errorMessage: 'Razorpay API credentials are not configured on the server.',
    };
  }

  if (!cfg.routeEnabled) {
    return {
      ok: false,
      configured: true,
      routeEnabled: false,
      onboardingStatus: 'PENDING',
      activationStatus: 'PENDING',
      routeApprovalBlocked: true,
      errorCode: 'RAZORPAY_ROUTE_NOT_ENABLED',
      errorMessage:
        'Razorpay Route is not yet enabled (RAZORPAY_ROUTE_ENABLED=false). Onboarding details are saved securely pending Route approval.',
    };
  }

  const doFetch = fetchFn || fetch;
  const authHeader = buildBasicAuthHeader(cfg.keyId, cfg.keySecret);

  try {
    const accountPayload: Record<string, unknown> = {
      email: input.email,
      phone: input.phone.replace(/\D/g, '').slice(-10),
      type: 'route',
      reference_id: input.referenceId.slice(0, 40),
      legal_business_name: input.legalBusinessName,
      business_type: input.businessType,
      contact_name: input.contactName,
      profile: {
        category: 'utilities',
        subcategory: 'parking',
        addresses: {
          registered: {
            street1: input.street1,
            street2: input.street2 || input.street1,
            city: input.city,
            state: input.state.toUpperCase(),
            postal_code: input.postalCode,
            country: 'IN',
          },
        },
      },
    };

    if (input.pan || input.gst) {
      accountPayload.legal_info = {
        ...(input.pan ? { pan: input.pan } : {}),
        ...(input.gst ? { gst: input.gst } : {}),
      };
    }

    const createAccRes = await doFetch('https://api.razorpay.com/v2/accounts', {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(accountPayload),
      signal: createTimeoutSignal(),
    });

    const accJson = await createAccRes.json().catch(() => ({}));
    if (!createAccRes.ok || !accJson?.id) {
      const errCode = accJson?.error?.code || `HTTP_${createAccRes.status}`;
      const isRouteBlocked =
        createAccRes.status === 403 ||
        String(accJson?.error?.description || '').toLowerCase().includes('route');
      return {
        ok: false,
        configured: true,
        routeEnabled: cfg.routeEnabled,
        onboardingStatus: isRouteBlocked ? 'PENDING' : 'REJECTED',
        activationStatus: isRouteBlocked ? 'PENDING' : 'REJECTED',
        routeApprovalBlocked: isRouteBlocked,
        errorCode: errCode,
        errorMessage:
          accJson?.error?.description ||
          `Failed to create Razorpay Linked Account (HTTP ${createAccRes.status}).`,
      };
    }

    const accountId = String(accJson.id);
    const rawAccountStatus = String(accJson.status || 'created');

    // Step 2: Request Route Product configuration
    const reqProdRes = await doFetch(
      `https://api.razorpay.com/v2/accounts/${encodeURIComponent(accountId)}/products`,
      {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          product_name: 'route',
          tnc_accepted: true,
        }),
        signal: createTimeoutSignal(),
      }
    );

    const prodJson = await reqProdRes.json().catch(() => ({}));
    let productId = prodJson?.id ? String(prodJson.id) : undefined;
    let rawProductStatus = prodJson?.activation_status ? String(prodJson.activation_status) : undefined;
    let requirementsPending = Array.isArray(prodJson?.fields_pending) ? prodJson.fields_pending : [];
    let tncAccepted = Boolean(prodJson?.tnc?.accepted);

    // Step 3: Patch settlement bank details if product created and bank info provided
    if (
      productId &&
      input.bankAccountNumber &&
      input.bankIfscCode &&
      input.beneficiaryName
    ) {
      const patchRes = await doFetch(
        `https://api.razorpay.com/v2/accounts/${encodeURIComponent(accountId)}/products/${encodeURIComponent(productId)}`,
        {
          method: 'PATCH',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            settlements: {
              account_number: input.bankAccountNumber,
              ifsc_code: input.bankIfscCode,
              beneficiary_name: input.beneficiaryName,
            },
            tnc_accepted: true,
          }),
          signal: createTimeoutSignal(),
        }
      );
      const patchJson = await patchRes.json().catch(() => ({}));
      if (patchRes.ok && patchJson?.id) {
        productId = String(patchJson.id);
        rawProductStatus = patchJson.activation_status ? String(patchJson.activation_status) : rawProductStatus;
        requirementsPending = Array.isArray(patchJson.fields_pending) ? patchJson.fields_pending : requirementsPending;
        tncAccepted = Boolean(patchJson?.tnc?.accepted ?? tncAccepted);
      }
    }

    const mapped = mapRazorpayStatusToParkXora({
      accountStatus: rawAccountStatus,
      productActivationStatus: rawProductStatus,
      hasLinkedAccountId: true,
    });

    return {
      ok: true,
      configured: true,
      routeEnabled: cfg.routeEnabled,
      accountId,
      productId,
      onboardingStatus: mapped,
      activationStatus: mapped,
      rawStatus: rawProductStatus || rawAccountStatus,
      requirementsPending,
      tncAccepted,
    };
  } catch (err: any) {
    return {
      ok: false,
      configured: true,
      routeEnabled: cfg.routeEnabled,
      onboardingStatus: 'PENDING',
      activationStatus: 'PENDING',
      errorCode: 'RAZORPAY_NETWORK_ERROR',
      errorMessage: err?.message || 'Network error while onboarding Linked Account with Razorpay Route.',
    };
  }
}

/**
 * Fetches live Linked Account & Route Product status from Razorpay v2 Accounts API.
 */
export async function fetchRazorpayLinkedAccountStatus(params: {
  accountId: string;
  productId?: string | null;
  fetchFn?: RazorpayFetchFn;
}): Promise<LinkedAccountApiResult> {
  const cfg = getRazorpayRouteConfig();
  if (!cfg.isConfigured || !cfg.keyId || !cfg.keySecret) {
    return {
      ok: false,
      configured: false,
      routeEnabled: cfg.routeEnabled,
      onboardingStatus: 'PENDING',
      activationStatus: 'PENDING',
      errorCode: 'RAZORPAY_NOT_CONFIGURED',
      errorMessage: 'Razorpay credentials not configured.',
    };
  }

  const doFetch = params.fetchFn || fetch;
  const authHeader = buildBasicAuthHeader(cfg.keyId, cfg.keySecret);

  try {
    const accRes = await doFetch(
      `https://api.razorpay.com/v2/accounts/${encodeURIComponent(params.accountId)}`,
      {
        method: 'GET',
        headers: { Authorization: authHeader },
        signal: createTimeoutSignal(),
      }
    );
    const accJson = await accRes.json().catch(() => ({}));
    if (!accRes.ok || !accJson?.id) {
      return {
        ok: false,
        configured: true,
        routeEnabled: cfg.routeEnabled,
        onboardingStatus: 'PENDING',
        activationStatus: 'PENDING',
        errorCode: accJson?.error?.code || `HTTP_${accRes.status}`,
        errorMessage: accJson?.error?.description || 'Unable to fetch Linked Account from Razorpay.',
      };
    }

    let prodJson: any = null;
    if (params.productId) {
      const prodRes = await doFetch(
        `https://api.razorpay.com/v2/accounts/${encodeURIComponent(params.accountId)}/products/${encodeURIComponent(params.productId)}`,
        {
          method: 'GET',
          headers: { Authorization: authHeader },
          signal: createTimeoutSignal(),
        }
      );
      prodJson = await prodRes.json().catch(() => null);
    }

    const mapped = mapRazorpayStatusToParkXora({
      accountStatus: accJson.status,
      productActivationStatus: prodJson?.activation_status,
      hasLinkedAccountId: true,
    });

    return {
      ok: true,
      configured: true,
      routeEnabled: cfg.routeEnabled,
      accountId: String(accJson.id),
      productId: params.productId || prodJson?.id,
      onboardingStatus: mapped,
      activationStatus: mapped,
      rawStatus: String(prodJson?.activation_status || accJson.status || ''),
      requirementsPending: Array.isArray(prodJson?.fields_pending) ? prodJson.fields_pending : [],
      tncAccepted: Boolean(prodJson?.tnc?.accepted),
    };
  } catch (err: any) {
    return {
      ok: false,
      configured: true,
      routeEnabled: cfg.routeEnabled,
      onboardingStatus: 'PENDING',
      activationStatus: 'PENDING',
      errorCode: 'RAZORPAY_NETWORK_ERROR',
      errorMessage: err?.message || 'Network error while syncing Linked Account status.',
    };
  }
}

export interface RouteTransferApiResult {
  ok: boolean;
  configured: boolean;
  routeEnabled: boolean;
  routeApprovalBlocked?: boolean;
  transferId?: string;
  status?: string;
  settlementStatus?: string;
  onHold?: boolean;
  amountPaise?: number;
  feePaise?: number | null;
  taxPaise?: number | null;
  settlementId?: string | null;
  errorCode?: string;
  errorMessage?: string;
  raw?: Record<string, unknown>;
}

/**
 * Creates a Route transfer from a captured payment:
 * POST /v1/payments/:payment_id/transfers
 * Always passes `on_hold: true` initially so funds are held until verified booking completion.
 */
export async function createRazorpayPaymentTransfer(params: {
  razorpayPaymentId: string;
  linkedAccountId: string;
  amountPaise: number;
  onHold?: boolean;
  onHoldUntilUnix?: number;
  idempotencyKey: string;
  notes?: Record<string, string>;
  linkedAccountNotes?: string[];
  fetchFn?: RazorpayFetchFn;
}): Promise<RouteTransferApiResult> {
  const cfg = getRazorpayRouteConfig();
  if (!cfg.isConfigured || !cfg.keyId || !cfg.keySecret) {
    return {
      ok: false,
      configured: false,
      routeEnabled: cfg.routeEnabled,
      errorCode: 'RAZORPAY_NOT_CONFIGURED',
      errorMessage: 'Razorpay credentials not configured.',
    };
  }

  if (!cfg.routeEnabled) {
    return {
      ok: false,
      configured: true,
      routeEnabled: false,
      routeApprovalBlocked: true,
      errorCode: 'RAZORPAY_ROUTE_NOT_ENABLED',
      errorMessage: 'Razorpay Route transfers are disabled until Route is approved and enabled.',
    };
  }

  if (!Number.isInteger(params.amountPaise) || params.amountPaise <= 0) {
    return {
      ok: false,
      configured: true,
      routeEnabled: true,
      errorCode: 'INVALID_TRANSFER_AMOUNT',
      errorMessage: 'Transfer amount in paise must be a positive integer.',
    };
  }

  const doFetch = params.fetchFn || fetch;
  const transferObj: Record<string, unknown> = {
    account: params.linkedAccountId,
    amount: params.amountPaise,
    currency: 'INR',
    on_hold: params.onHold ?? true,
    notes: {
      ...(params.notes || {}),
      idempotency_key: params.idempotencyKey,
    },
  };
  if (params.onHold !== false && params.onHoldUntilUnix) {
    transferObj.on_hold_until = params.onHoldUntilUnix;
  }
  if (params.linkedAccountNotes && params.linkedAccountNotes.length > 0) {
    transferObj.linked_account_notes = params.linkedAccountNotes;
  }

  try {
    const res = await fetchWithRetry(
      doFetch,
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(params.razorpayPaymentId)}/transfers`,
      {
        method: 'POST',
        headers: {
          Authorization: buildBasicAuthHeader(cfg.keyId, cfg.keySecret),
          'Content-Type': 'application/json',
          'X-Razorpay-Idempotency-Key': params.idempotencyKey,
        },
        body: JSON.stringify({ transfers: [transferObj] }),
      }
    );

    const json = await res.json().catch(() => ({}));
    const item = Array.isArray(json?.items) ? json.items[0] : json?.id ? json : null;

    if (!res.ok || !item?.id) {
      const desc = String(json?.error?.description || `Route transfer failed (HTTP ${res.status}).`);
      const routeBlocked =
        res.status === 403 ||
        desc.toLowerCase().includes('route is not enabled') ||
        desc.toLowerCase().includes('permission') ||
        desc.toLowerCase().includes('hold');
      return {
        ok: false,
        configured: true,
        routeEnabled: cfg.routeEnabled,
        routeApprovalBlocked: routeBlocked,
        errorCode: json?.error?.code || `HTTP_${res.status}`,
        errorMessage: desc,
        raw: json,
      };
    }

    return {
      ok: true,
      configured: true,
      routeEnabled: true,
      transferId: String(item.id),
      status: String(item.status || 'created').toLowerCase(),
      settlementStatus: item.settlement_status ? String(item.settlement_status).toLowerCase() : (item.on_hold ? 'on_hold' : 'pending'),
      onHold: Boolean(item.on_hold),
      amountPaise: Number(item.amount || params.amountPaise),
      feePaise: item.fees !== undefined && item.fees !== null ? Number(item.fees) : null,
      taxPaise: item.tax !== undefined && item.tax !== null ? Number(item.tax) : null,
      settlementId: item.recipient_settlement_id ? String(item.recipient_settlement_id) : null,
      raw: item,
    };
  } catch (err: any) {
    return {
      ok: false,
      configured: true,
      routeEnabled: cfg.routeEnabled,
      errorCode: 'RAZORPAY_NETWORK_ERROR',
      errorMessage: err?.message || 'Network error while creating Razorpay Route transfer.',
    };
  }
}

/**
 * Releases settlement hold on a Route transfer: PATCH /v1/transfers/:id { on_hold: false }
 */
export async function releaseRazorpayTransferHold(params: {
  razorpayTransferId: string;
  fetchFn?: RazorpayFetchFn;
}): Promise<RouteTransferApiResult> {
  const cfg = getRazorpayRouteConfig();
  if (!cfg.isConfigured || !cfg.keyId || !cfg.keySecret) {
    return {
      ok: false,
      configured: false,
      routeEnabled: cfg.routeEnabled,
      errorCode: 'RAZORPAY_NOT_CONFIGURED',
      errorMessage: 'Razorpay credentials not configured.',
    };
  }
  if (!cfg.routeEnabled) {
    return {
      ok: false,
      configured: true,
      routeEnabled: false,
      routeApprovalBlocked: true,
      errorCode: 'RAZORPAY_ROUTE_NOT_ENABLED',
      errorMessage: 'Razorpay Route is not enabled.',
    };
  }

  const doFetch = params.fetchFn || fetch;
  try {
    const res = await doFetch(
      `https://api.razorpay.com/v1/transfers/${encodeURIComponent(params.razorpayTransferId)}`,
      {
        method: 'PATCH',
        headers: {
          Authorization: buildBasicAuthHeader(cfg.keyId, cfg.keySecret),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ on_hold: false }),
        signal: createTimeoutSignal(),
      }
    );

    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json?.id) {
      return {
        ok: false,
        configured: true,
        routeEnabled: true,
        errorCode: json?.error?.code || `HTTP_${res.status}`,
        errorMessage: json?.error?.description || `Failed to release Route transfer hold (HTTP ${res.status}).`,
        raw: json,
      };
    }

    return {
      ok: true,
      configured: true,
      routeEnabled: true,
      transferId: String(json.id),
      status: String(json.status || 'processed').toLowerCase(),
      settlementStatus: json.settlement_status ? String(json.settlement_status).toLowerCase() : 'pending',
      onHold: Boolean(json.on_hold),
      amountPaise: Number(json.amount || 0),
      feePaise: json.fees !== undefined && json.fees !== null ? Number(json.fees) : null,
      taxPaise: json.tax !== undefined && json.tax !== null ? Number(json.tax) : null,
      settlementId: json.recipient_settlement_id ? String(json.recipient_settlement_id) : null,
      raw: json,
    };
  } catch (err: any) {
    return {
      ok: false,
      configured: true,
      routeEnabled: cfg.routeEnabled,
      errorCode: 'RAZORPAY_NETWORK_ERROR',
      errorMessage: err?.message || 'Network error while releasing Route transfer hold.',
    };
  }
}

/**
 * Reverses a Route transfer (full or partial): POST /v1/transfers/:id/reversals
 */
export async function reverseRazorpayTransfer(params: {
  razorpayTransferId: string;
  amountPaise: number;
  idempotencyKey: string;
  notes?: Record<string, string>;
  fetchFn?: RazorpayFetchFn;
}): Promise<{
  ok: boolean;
  configured: boolean;
  reversalId?: string;
  status?: 'processed' | 'pending' | 'failed';
  amountPaise?: number;
  errorCode?: string;
  errorMessage?: string;
  raw?: Record<string, unknown>;
}> {
  const cfg = getRazorpayRouteConfig();
  if (!cfg.isConfigured || !cfg.keyId || !cfg.keySecret) {
    return {
      ok: false,
      configured: false,
      status: 'failed',
      errorCode: 'RAZORPAY_NOT_CONFIGURED',
      errorMessage: 'Razorpay credentials not configured.',
    };
  }
  if (!Number.isInteger(params.amountPaise) || params.amountPaise <= 0) {
    return {
      ok: false,
      configured: true,
      status: 'failed',
      errorCode: 'INVALID_REVERSAL_AMOUNT',
      errorMessage: 'Reversal amount in paise must be positive.',
    };
  }

  const doFetch = params.fetchFn || fetch;
  try {
    const res = await doFetch(
      `https://api.razorpay.com/v1/transfers/${encodeURIComponent(params.razorpayTransferId)}/reversals`,
      {
        method: 'POST',
        headers: {
          Authorization: buildBasicAuthHeader(cfg.keyId, cfg.keySecret),
          'Content-Type': 'application/json',
          'X-Razorpay-Idempotency-Key': params.idempotencyKey,
        },
        body: JSON.stringify({
          amount: params.amountPaise,
          notes: {
            ...(params.notes || {}),
            idempotency_key: params.idempotencyKey,
          },
        }),
        signal: createTimeoutSignal(),
      }
    );

    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json?.id) {
      return {
        ok: false,
        configured: true,
        status: 'failed',
        errorCode: json?.error?.code || `HTTP_${res.status}`,
        errorMessage: json?.error?.description || `Route transfer reversal failed (HTTP ${res.status}).`,
        raw: json,
      };
    }

    const rawStatus = String(json.status || 'processed').toLowerCase();
    const mapped: 'processed' | 'pending' | 'failed' =
      rawStatus === 'failed' ? 'failed' : rawStatus === 'pending' ? 'pending' : 'processed';

    return {
      ok: mapped !== 'failed',
      configured: true,
      reversalId: String(json.id),
      status: mapped,
      amountPaise: Number(json.amount || params.amountPaise),
      raw: json,
    };
  } catch (err: any) {
    return {
      ok: false,
      configured: true,
      status: 'failed',
      errorCode: 'RAZORPAY_NETWORK_ERROR',
      errorMessage: err?.message || 'Network error while reversing Route transfer.',
    };
  }
}

/**
 * Fetches live transfer status from Razorpay: GET /v1/transfers/:id
 */
export async function fetchRazorpayTransfer(params: {
  razorpayTransferId: string;
  fetchFn?: RazorpayFetchFn;
}): Promise<RouteTransferApiResult> {
  const cfg = getRazorpayRouteConfig();
  if (!cfg.isConfigured || !cfg.keyId || !cfg.keySecret) {
    return {
      ok: false,
      configured: false,
      routeEnabled: cfg.routeEnabled,
      errorCode: 'RAZORPAY_NOT_CONFIGURED',
      errorMessage: 'Razorpay credentials not configured.',
    };
  }

  const doFetch = params.fetchFn || fetch;
  try {
    const res = await doFetch(
      `https://api.razorpay.com/v1/transfers/${encodeURIComponent(params.razorpayTransferId)}`,
      {
        method: 'GET',
        headers: {
          Authorization: buildBasicAuthHeader(cfg.keyId, cfg.keySecret),
        },
        signal: createTimeoutSignal(),
      }
    );
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json?.id) {
      return {
        ok: false,
        configured: true,
        routeEnabled: cfg.routeEnabled,
        errorCode: json?.error?.code || `HTTP_${res.status}`,
        errorMessage: json?.error?.description || `Failed to fetch transfer (HTTP ${res.status}).`,
        raw: json,
      };
    }

    return {
      ok: true,
      configured: true,
      routeEnabled: cfg.routeEnabled,
      transferId: String(json.id),
      status: String(json.status || 'created').toLowerCase(),
      settlementStatus: json.settlement_status ? String(json.settlement_status).toLowerCase() : (json.on_hold ? 'on_hold' : 'pending'),
      onHold: Boolean(json.on_hold),
      amountPaise: Number(json.amount || 0),
      feePaise: json.fees !== undefined && json.fees !== null ? Number(json.fees) : null,
      taxPaise: json.tax !== undefined && json.tax !== null ? Number(json.tax) : null,
      settlementId: json.recipient_settlement_id ? String(json.recipient_settlement_id) : null,
      raw: json,
    };
  } catch (err: any) {
    return {
      ok: false,
      configured: true,
      routeEnabled: cfg.routeEnabled,
      errorCode: 'RAZORPAY_NETWORK_ERROR',
      errorMessage: err?.message || 'Network error while fetching Razorpay transfer.',
    };
  }
}

/**
 * Fetches transfers attached to a Razorpay payment: GET /v1/payments/:id/transfers
 */
export async function fetchRazorpayPaymentTransfers(params: {
  razorpayPaymentId: string;
  fetchFn?: RazorpayFetchFn;
}): Promise<{
  ok: boolean;
  configured: boolean;
  transfers: Array<{
    id: string;
    recipient: string;
    amountPaise: number;
    status: string;
    settlementStatus: string;
    onHold: boolean;
    feePaise: number | null;
    taxPaise: number | null;
  }>;
  errorMessage?: string;
}> {
  const cfg = getRazorpayRouteConfig();
  if (!cfg.isConfigured || !cfg.keyId || !cfg.keySecret) {
    return { ok: false, configured: false, transfers: [], errorMessage: 'Razorpay not configured.' };
  }
  const doFetch = params.fetchFn || fetch;
  try {
    const res = await doFetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(params.razorpayPaymentId)}/transfers`,
      {
        method: 'GET',
        headers: { Authorization: buildBasicAuthHeader(cfg.keyId, cfg.keySecret) },
        signal: createTimeoutSignal(),
      }
    );
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        configured: true,
        transfers: [],
        errorMessage: json?.error?.description || `HTTP_${res.status}`,
      };
    }
    const items = Array.isArray(json?.items) ? json.items : [];
    return {
      ok: true,
      configured: true,
      transfers: items.map((t: any) => ({
        id: String(t.id),
        recipient: String(t.recipient || ''),
        amountPaise: Number(t.amount || 0),
        status: String(t.status || '').toLowerCase(),
        settlementStatus: String(t.settlement_status || (t.on_hold ? 'on_hold' : 'pending')).toLowerCase(),
        onHold: Boolean(t.on_hold),
        feePaise: t.fees !== undefined && t.fees !== null ? Number(t.fees) : null,
        taxPaise: t.tax !== undefined && t.tax !== null ? Number(t.tax) : null,
      })),
    };
  } catch (err: any) {
    return { ok: false, configured: true, transfers: [], errorMessage: err?.message };
  }
}
