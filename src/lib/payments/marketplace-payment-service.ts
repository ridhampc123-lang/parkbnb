import crypto from 'crypto';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { ensureValidUuid, repository } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import {
  Booking,
  OwnerRouteAccount,
  OwnerTransferRecord,
  PaymentLedgerRecord,
  ReconciliationDiscrepancyRecord,
  ReconciliationRunRecord,
  RouteOnboardingStatus,
  RouteSettlementStatus,
  RouteTransferStatus,
  TransferReversalRecord,
  WebhookEventInboxRecord,
} from '@/types/database';
import { RazorpayFetchFn } from '@/lib/cancellation/razorpay-gateway';
import {
  calculateMarketplaceSplitPaise,
  commissionService,
  inrToPaise,
  paiseToInr,
} from './commission-engine';
import {
  createRazorpayPaymentTransfer,
  CreateLinkedAccountInput,
  fetchRazorpayLinkedAccountStatus,
  fetchRazorpayPayment,
  fetchRazorpayPaymentTransfers,
  fetchRazorpayTransfer,
  getRazorpayRouteConfig,
  mapRazorpayStatusToParkXora,
  onboardRazorpayLinkedAccount,
  releaseRazorpayTransferHold,
  reverseRazorpayTransfer,
} from './razorpay-route';

class InMemoryPaymentMarketplaceStore {
  routeAccounts = new Map<string, OwnerRouteAccount>();
  paymentLedger = new Map<string, PaymentLedgerRecord>();
  transfers = new Map<string, OwnerTransferRecord>();
  reversals = new Map<string, TransferReversalRecord>();
  webhookInbox = new Map<string, WebhookEventInboxRecord>();
  reconciliationRuns: ReconciliationRunRecord[] = [];
  reconciliationDiscrepancies = new Map<string, ReconciliationDiscrepancyRecord>();
  locks = new Map<string, Promise<unknown>>();
}

const globalForPay = globalThis as unknown as {
  __parkxoraPaymentMarketplaceStore?: InMemoryPaymentMarketplaceStore;
};

export function getPaymentMemStore(): InMemoryPaymentMarketplaceStore {
  if (!globalForPay.__parkxoraPaymentMarketplaceStore) {
    globalForPay.__parkxoraPaymentMarketplaceStore = new InMemoryPaymentMarketplaceStore();
  }
  return globalForPay.__parkxoraPaymentMarketplaceStore;
}

let warnedMissingDistributedLockRpc = false;

async function acquireDistributedFinancialLock(
  lockKey: string,
  ownerToken: string,
  ttlSeconds = 30,
  waitTimeoutMs = 15_000
): Promise<{ acquired: boolean; supported: boolean }> {
  if (!getSupabaseConfigStatus().isConfigured || process.env.NODE_ENV === 'test') {
    return { acquired: true, supported: false };
  }
  const supabase = getSupabaseServiceRoleClient();
  if (!supabase) {
    return { acquired: true, supported: false };
  }

  const deadline = Date.now() + waitTimeoutMs;
  let attempt = 0;

  while (Date.now() < deadline) {
    try {
      const { data, error } = await supabase.rpc('acquire_financial_lock', {
        p_lock_key: lockKey,
        p_owner_token: ownerToken,
        p_ttl_seconds: ttlSeconds,
      });

      if (error) {
        // Migration not yet applied: fall back to in-process lock gracefully without breaking payments
        if (
          error.code === 'PGRST202' ||
          error.code === '42883' ||
          error.message?.includes('acquire_financial_lock')
        ) {
          if (!warnedMissingDistributedLockRpc) {
            warnedMissingDistributedLockRpc = true;
            console.warn(
              '[PaymentLock] acquire_financial_lock RPC not yet migrated; using in-process lock only.'
            );
          }
          return { acquired: true, supported: false };
        }
        // Fail closed on unexpected DB errors so concurrent financial ops don't race silently
        throw new Error(`Unable to acquire distributed financial lock: ${error.message}`);
      }

      if (data === true) {
        return { acquired: true, supported: true };
      }
    } catch (err) {
      throw err;
    }

    attempt += 1;
    const delayMs = Math.min(400, 60 * attempt);
    await new Promise((r) => setTimeout(r, delayMs));
  }

  return { acquired: false, supported: true };
}

async function releaseDistributedFinancialLock(lockKey: string, ownerToken: string): Promise<void> {
  if (!getSupabaseConfigStatus().isConfigured || process.env.NODE_ENV === 'test') return;
  const supabase = getSupabaseServiceRoleClient();
  if (!supabase) return;
  try {
    await supabase.rpc('release_financial_lock', {
      p_lock_key: lockKey,
      p_owner_token: ownerToken,
    });
  } catch (err) {
    console.warn('[PaymentLock] Failed to release distributed lock (will auto-expire):', err);
  }
}

export async function withFinancialLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
  const mem = getPaymentMemStore();
  const prev = mem.locks.get(lockKey) || Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((res) => {
    release = res;
  });
  const chained = prev.then(() => next, () => next);
  mem.locks.set(lockKey, chained);

  await prev.catch(() => {});
  const ownerToken = crypto.randomUUID();
  let distributedAcquired = false;
  try {
    const lockRes = await acquireDistributedFinancialLock(lockKey, ownerToken);
    if (!lockRes.acquired) {
      throw new Error(
        `Financial operation for "${lockKey}" is currently in progress. Please retry in a few seconds.`
      );
    }
    distributedAcquired = lockRes.supported;
    return await fn();
  } finally {
    if (distributedAcquired) {
      await releaseDistributedFinancialLock(lockKey, ownerToken);
    }
    release();
    if (mem.locks.get(lockKey) === chained) {
      mem.locks.delete(lockKey);
    }
  }
}

class MarketplacePaymentService {
  private isLivePostgres(): boolean {
    return getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test';
  }

  private getAdminClient() {
    if (!this.isLivePostgres()) return null;
    return getSupabaseServiceRoleClient();
  }

  // ------------------------------------------------------------------
  // 1. OWNER ROUTE LINKED ACCOUNT ONBOARDING & STATUS TRACKING
  // ------------------------------------------------------------------
  async getOwnerRouteAccount(ownerId: string): Promise<OwnerRouteAccount | null> {
    const mem = getPaymentMemStore();
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('owner_route_accounts')
          .select('*')
          .eq('owner_id', ensureValidUuid(ownerId))
          .maybeSingle();
        if (!error && data) {
          mem.routeAccounts.set(ownerId, data as OwnerRouteAccount);
          return data as OwnerRouteAccount;
        }
      } catch {}
    }
    return mem.routeAccounts.get(ownerId) || null;
  }

  async getAllOwnerRouteAccounts(): Promise<OwnerRouteAccount[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('owner_route_accounts')
          .select('*')
          .order('updated_at', { ascending: false });
        if (!error && data) return data as OwnerRouteAccount[];
      } catch {}
    }
    return Array.from(getPaymentMemStore().routeAccounts.values());
  }

  private async saveOwnerRouteAccount(account: OwnerRouteAccount): Promise<OwnerRouteAccount> {
    getPaymentMemStore().routeAccounts.set(account.owner_id, account);
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('owner_route_accounts')
          .upsert(
            {
              id: account.id,
              owner_id: ensureValidUuid(account.owner_id),
              razorpay_linked_account_id: account.razorpay_linked_account_id || null,
              razorpay_product_id: account.razorpay_product_id || null,
              onboarding_status: account.onboarding_status,
              activation_status: account.activation_status,
              razorpay_raw_status: account.razorpay_raw_status || null,
              reference_id: account.reference_id || null,
              business_type: account.business_type || null,
              tnc_accepted: account.tnc_accepted,
              tnc_accepted_at: account.tnc_accepted_at || null,
              requirements_pending: account.requirements_pending || [],
              last_error: account.last_error || null,
              last_synced_at: account.last_synced_at || null,
              updated_at: account.updated_at,
            },
            { onConflict: 'owner_id' }
          )
          .select()
          .maybeSingle();
        if (!error && data) {
          getPaymentMemStore().routeAccounts.set(account.owner_id, data as OwnerRouteAccount);
          return data as OwnerRouteAccount;
        }
      } catch (err: any) {
        console.warn('[MarketplacePaymentService] saveOwnerRouteAccount notice:', err?.message);
      }
    }
    return account;
  }

  async onboardOwnerRouteAccount(params: {
    ownerId: string;
    actorId: string;
    actorRole: string;
    input: Omit<CreateLinkedAccountInput, 'ownerId' | 'referenceId'>;
    fetchFn?: RazorpayFetchFn;
  }): Promise<{
    success: boolean;
    account?: OwnerRouteAccount;
    routeApprovalBlocked?: boolean;
    error?: string;
  }> {
    const isAdmin = ['super_admin', 'admin', 'finance_manager', 'verification_manager'].includes(params.actorRole);
    if (!isAdmin && params.actorId !== params.ownerId) {
      return { success: false, error: 'Forbidden: You cannot modify another owner’s Route linked account.' };
    }

    const existing = await this.getOwnerRouteAccount(params.ownerId);
    if (existing?.razorpay_linked_account_id && existing.activation_status === 'ACTIVE') {
      return { success: true, account: existing };
    }

    const provider = await repository.getProviderProfile(params.ownerId);
    const referenceId = provider?.owner_public_id || `PBN_OWN_${params.ownerId.slice(0, 12)}`;
    const nowIso = new Date().toISOString();

    const apiRes = await onboardRazorpayLinkedAccount(
      {
        ...params.input,
        ownerId: params.ownerId,
        referenceId,
      },
      params.fetchFn
    );

    const record: OwnerRouteAccount = {
      id: existing?.id || crypto.randomUUID(),
      owner_id: params.ownerId,
      razorpay_linked_account_id: apiRes.accountId || existing?.razorpay_linked_account_id || null,
      razorpay_product_id: apiRes.productId || existing?.razorpay_product_id || null,
      onboarding_status: apiRes.onboardingStatus,
      activation_status: apiRes.activationStatus,
      razorpay_raw_status: apiRes.rawStatus || existing?.razorpay_raw_status || null,
      reference_id: referenceId,
      business_type: params.input.businessType,
      tnc_accepted: apiRes.tncAccepted ?? false,
      tnc_accepted_at: apiRes.tncAccepted ? nowIso : existing?.tnc_accepted_at || null,
      requirements_pending: apiRes.requirementsPending || [],
      last_error: apiRes.ok ? null : apiRes.errorMessage || null,
      last_synced_at: nowIso,
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
    };

    const saved = await this.saveOwnerRouteAccount(record);

    await commissionService.recordFinancialAudit({
      actor_id: params.actorId,
      actor_role: params.actorRole,
      action: apiRes.ok ? 'ROUTE_LINKED_ACCOUNT_ONBOARDED' : 'ROUTE_LINKED_ACCOUNT_ONBOARDING_FAILED',
      entity_type: 'owner_route_accounts',
      entity_id: saved.id,
      previous_values: existing ? { onboarding_status: existing.onboarding_status, activation_status: existing.activation_status } : null,
      new_values: {
        onboarding_status: saved.onboarding_status,
        activation_status: saved.activation_status,
        razorpay_linked_account_id: saved.razorpay_linked_account_id,
      },
      reason: apiRes.ok ? 'Razorpay Route linked account initiated' : (apiRes.errorMessage || 'Onboarding pending/failed'),
    });

    return {
      success: apiRes.ok,
      account: saved,
      routeApprovalBlocked: apiRes.routeApprovalBlocked,
      error: apiRes.ok ? undefined : apiRes.errorMessage,
    };
  }

  async syncOwnerRouteAccountStatus(params: {
    ownerId: string;
    actorId: string;
    actorRole: string;
    fetchFn?: RazorpayFetchFn;
  }): Promise<{ success: boolean; account?: OwnerRouteAccount; error?: string }> {
    const isAdmin = ['super_admin', 'admin', 'finance_manager', 'verification_manager'].includes(params.actorRole);
    if (!isAdmin && params.actorId !== params.ownerId) {
      return { success: false, error: 'Forbidden: Unauthorized linked account sync.' };
    }

    const existing = await this.getOwnerRouteAccount(params.ownerId);
    if (!existing || !existing.razorpay_linked_account_id) {
      return { success: false, error: 'Owner has not initiated Razorpay Route onboarding yet.' };
    }

    const apiRes = await fetchRazorpayLinkedAccountStatus({
      accountId: existing.razorpay_linked_account_id,
      productId: existing.razorpay_product_id,
      fetchFn: params.fetchFn,
    });

    if (!apiRes.ok) {
      return { success: false, account: existing, error: apiRes.errorMessage };
    }

    const nowIso = new Date().toISOString();
    const updated: OwnerRouteAccount = {
      ...existing,
      razorpay_product_id: apiRes.productId || existing.razorpay_product_id,
      onboarding_status: apiRes.onboardingStatus,
      activation_status: apiRes.activationStatus,
      razorpay_raw_status: apiRes.rawStatus || existing.razorpay_raw_status,
      requirements_pending: apiRes.requirementsPending || existing.requirements_pending,
      tnc_accepted: apiRes.tncAccepted ?? existing.tnc_accepted,
      last_error: null,
      last_synced_at: nowIso,
      updated_at: nowIso,
    };
    const saved = await this.saveOwnerRouteAccount(updated);

    await commissionService.recordFinancialAudit({
      actor_id: params.actorId,
      actor_role: params.actorRole,
      action: 'ROUTE_LINKED_ACCOUNT_SYNCED',
      entity_type: 'owner_route_accounts',
      entity_id: saved.id,
      previous_values: { activation_status: existing.activation_status },
      new_values: { activation_status: saved.activation_status, raw: saved.razorpay_raw_status },
      reason: 'Synced live status from Razorpay Route API',
    });

    return { success: true, account: saved };
  }

  // ------------------------------------------------------------------
  // 2. PAYMENT LEDGER & CAPTURE VERIFICATION
  // ------------------------------------------------------------------
  async getPaymentLedgerByPaymentId(razorpayPaymentId: string): Promise<PaymentLedgerRecord | null> {
    const mem = getPaymentMemStore();
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('payment_ledger')
          .select('*')
          .eq('razorpay_payment_id', razorpayPaymentId)
          .maybeSingle();
        if (!error && data) {
          mem.paymentLedger.set(data.razorpay_payment_id, data as PaymentLedgerRecord);
          return data as PaymentLedgerRecord;
        }
      } catch {}
    }
    return mem.paymentLedger.get(razorpayPaymentId) || null;
  }

  async getPaymentLedgerByBookingId(bookingId: string): Promise<PaymentLedgerRecord[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('payment_ledger')
          .select('*')
          .eq('booking_id', ensureValidUuid(bookingId))
          .order('created_at', { ascending: false });
        if (!error && data) return data as PaymentLedgerRecord[];
      } catch {}
    }
    return Array.from(getPaymentMemStore().paymentLedger.values())
      .filter((l) => l.booking_id === bookingId)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  async getAllPaymentLedger(limit = 500): Promise<PaymentLedgerRecord[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('payment_ledger')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(limit);
        if (!error && data) return data as PaymentLedgerRecord[];
      } catch {}
    }
    return Array.from(getPaymentMemStore().paymentLedger.values())
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, limit);
  }

  async verifyRazorpayCapturedPayment(params: {
    bookingId: string;
    expectedOrderId?: string;
    paymentId: string;
    expectedAmountPaise: number;
    fetchFn?: RazorpayFetchFn;
  }): Promise<{
    valid: boolean;
    reason?: string;
    gatewayFeePaise?: number | null;
    gatewayTaxPaise?: number | null;
    method?: string;
    verifiedOrderId?: string;
  }> {
    const cfg = getRazorpayRouteConfig();
    if (!cfg.isConfigured) {
      if (process.env.NODE_ENV === 'test' && !params.fetchFn) {
        return {
          valid: true,
          verifiedOrderId: params.expectedOrderId,
          gatewayFeePaise: null,
          gatewayTaxPaise: null,
        };
      }
      return { valid: false, reason: 'Razorpay server credentials are not configured.' };
    }

    const fetched = await fetchRazorpayPayment({
      paymentId: params.paymentId,
      fetchFn: params.fetchFn,
    });

    if (!fetched.ok || !fetched.payment) {
      return {
        valid: false,
        reason: fetched.errorMessage || 'Unable to verify payment status with Razorpay API.',
      };
    }

    const p = fetched.payment;
    if (p.currency.toUpperCase() !== 'INR') {
      return { valid: false, reason: `Currency mismatch: expected INR, received ${p.currency}.` };
    }

    if (params.expectedOrderId && p.order_id && p.order_id !== params.expectedOrderId) {
      return {
        valid: false,
        reason: `Order ID mismatch: payment belongs to ${p.order_id}, expected ${params.expectedOrderId}.`,
      };
    }

    if (p.notes?.booking_id && p.notes.booking_id !== params.bookingId) {
      return {
        valid: false,
        reason: `Booking ID substitution blocked: payment notes reference ${p.notes.booking_id}.`,
      };
    }

    if (p.amount !== params.expectedAmountPaise) {
      return {
        valid: false,
        reason: `Payment amount mismatch: captured ${p.amount} paise, expected ${params.expectedAmountPaise} paise.`,
      };
    }

    if (p.status !== 'captured' && !p.captured) {
      return {
        valid: false,
        reason: `Payment ${p.id} is not captured (status: ${p.status}).`,
      };
    }

    return {
      valid: true,
      gatewayFeePaise: p.fee ?? null,
      gatewayTaxPaise: p.tax ?? null,
      method: p.method,
      verifiedOrderId: p.order_id || params.expectedOrderId,
    };
  }

  async recordMarketplacePaymentAndCreateTransfer(params: {
    booking: Booking;
    extensionId?: string | null;
    razorpayOrderId: string;
    razorpayPaymentId: string;
    grossAmountPaise: number;
    commissionPercentage: number;
    gatewayFeePaise?: number | null;
    gatewayTaxPaise?: number | null;
    entryKind?: 'payment' | 'extension_payment';
    fetchFn?: RazorpayFetchFn;
  }): Promise<{
    ledger: PaymentLedgerRecord;
    transfer: OwnerTransferRecord;
  }> {
    return withFinancialLock(`pay:${params.razorpayPaymentId}`, async () => {
      const split = calculateMarketplaceSplitPaise(params.grossAmountPaise, params.commissionPercentage);
      const nowIso = new Date().toISOString();

      let ledger = await this.getPaymentLedgerByPaymentId(params.razorpayPaymentId);
      if (!ledger) {
        ledger = {
          id: crypto.randomUUID(),
          booking_id: params.booking.id,
          extension_id: params.extensionId || null,
          customer_id: params.booking.customer_id,
          owner_id: params.booking.provider_id,
          razorpay_order_id: params.razorpayOrderId,
          razorpay_payment_id: params.razorpayPaymentId,
          gross_amount_paise: split.grossAmountPaise,
          commission_percentage: split.commissionPercentage,
          platform_commission_paise: split.platformCommissionPaise,
          owner_share_paise: split.ownerSharePaise,
          gateway_fee_paise: params.gatewayFeePaise ?? null,
          gateway_tax_paise: params.gatewayTaxPaise ?? null,
          route_fee_paise: null,
          route_tax_paise: null,
          payment_status: 'captured',
          entry_kind: params.entryKind || 'payment',
          notes: {
            booking_reference: params.booking.booking_reference,
          },
          created_at: nowIso,
          updated_at: nowIso,
        };

        getPaymentMemStore().paymentLedger.set(ledger.razorpay_payment_id, ledger);

        const supabase = this.getAdminClient();
        if (supabase) {
          try {
            const { data, error } = await supabase
              .from('payment_ledger')
              .upsert(
                {
                  id: ledger.id,
                  booking_id: ensureValidUuid(ledger.booking_id),
                  extension_id: ledger.extension_id ? ensureValidUuid(ledger.extension_id) : null,
                  customer_id: ensureValidUuid(ledger.customer_id),
                  owner_id: ensureValidUuid(ledger.owner_id),
                  razorpay_order_id: ledger.razorpay_order_id,
                  razorpay_payment_id: ledger.razorpay_payment_id,
                  gross_amount_paise: ledger.gross_amount_paise,
                  commission_percentage: ledger.commission_percentage,
                  platform_commission_paise: ledger.platform_commission_paise,
                  owner_share_paise: ledger.owner_share_paise,
                  gateway_fee_paise: ledger.gateway_fee_paise,
                  gateway_tax_paise: ledger.gateway_tax_paise,
                  payment_status: ledger.payment_status,
                  entry_kind: ledger.entry_kind,
                  notes: ledger.notes || {},
                },
                { onConflict: 'razorpay_payment_id' }
              )
              .select()
              .maybeSingle();
            if (!error && data) {
              ledger = data as PaymentLedgerRecord;
              getPaymentMemStore().paymentLedger.set(ledger.razorpay_payment_id, ledger);
            }
          } catch (err: any) {
            console.warn('[MarketplacePaymentService] recordPaymentLedger notice:', err?.message);
          }
        }
      }

      const transfer = await this.ensureHeldRouteTransferForLedger({
        booking: params.booking,
        ledger,
        fetchFn: params.fetchFn,
      });

      return { ledger, transfer };
    });
  }

  // ------------------------------------------------------------------
  // 3. RAZORPAY ROUTE TRANSFERS & SETTLEMENT HOLDS
  // ------------------------------------------------------------------
  async getTransfersByBookingId(bookingId: string): Promise<OwnerTransferRecord[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('owner_transfer_records')
          .select('*')
          .eq('booking_id', ensureValidUuid(bookingId))
          .order('created_at', { ascending: false });
        if (!error && data) return data as OwnerTransferRecord[];
      } catch {}
    }
    return Array.from(getPaymentMemStore().transfers.values())
      .filter((t) => t.booking_id === bookingId)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  async getTransfersByOwnerId(ownerId: string): Promise<OwnerTransferRecord[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('owner_transfer_records')
          .select('*')
          .eq('owner_id', ensureValidUuid(ownerId))
          .order('created_at', { ascending: false });
        if (!error && data) return data as OwnerTransferRecord[];
      } catch {}
    }
    return Array.from(getPaymentMemStore().transfers.values())
      .filter((t) => t.owner_id === ownerId)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  async getAllTransfers(limit = 500): Promise<OwnerTransferRecord[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('owner_transfer_records')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(limit);
        if (!error && data) return data as OwnerTransferRecord[];
      } catch {}
    }
    return Array.from(getPaymentMemStore().transfers.values())
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, limit);
  }

  private async saveTransferRecord(rec: OwnerTransferRecord): Promise<OwnerTransferRecord> {
    getPaymentMemStore().transfers.set(rec.id, rec);
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('owner_transfer_records')
          .upsert(
            {
              id: rec.id,
              booking_id: ensureValidUuid(rec.booking_id),
              extension_id: rec.extension_id ? ensureValidUuid(rec.extension_id) : null,
              payment_ledger_id: rec.payment_ledger_id ? ensureValidUuid(rec.payment_ledger_id) : null,
              owner_id: ensureValidUuid(rec.owner_id),
              razorpay_payment_id: rec.razorpay_payment_id || null,
              razorpay_linked_account_id: rec.razorpay_linked_account_id || null,
              razorpay_transfer_id: rec.razorpay_transfer_id || null,
              idempotency_key: rec.idempotency_key,
              amount_paise: rec.amount_paise,
              reversed_amount_paise: rec.reversed_amount_paise,
              transfer_status: rec.transfer_status,
              settlement_status: rec.settlement_status,
              on_hold: rec.on_hold,
              on_hold_until: rec.on_hold_until || null,
              razorpay_settlement_id: rec.razorpay_settlement_id || null,
              route_fee_paise: rec.route_fee_paise ?? null,
              route_tax_paise: rec.route_tax_paise ?? null,
              released_at: rec.released_at || null,
              released_by: rec.released_by ? ensureValidUuid(rec.released_by) : null,
              settled_at: rec.settled_at || null,
              failure_reason: rec.failure_reason || null,
              updated_at: rec.updated_at,
            },
            { onConflict: 'idempotency_key' }
          )
          .select()
          .maybeSingle();
        if (!error && data) {
          getPaymentMemStore().transfers.set(data.id, data as OwnerTransferRecord);
          return data as OwnerTransferRecord;
        }
      } catch (err: any) {
        console.warn('[MarketplacePaymentService] saveTransferRecord notice:', err?.message);
      }
    }
    return rec;
  }

  /**
   * Idempotently creates a held Route transfer (`on_hold: true`) for a captured payment ledger entry.
   * Never creates duplicate transfers for the same booking/extension.
   */
  async ensureHeldRouteTransferForLedger(params: {
    booking: Booking;
    ledger: PaymentLedgerRecord;
    fetchFn?: RazorpayFetchFn;
  }): Promise<OwnerTransferRecord> {
    const idemKey = params.ledger.extension_id
      ? `trf:ext:${params.ledger.extension_id}`
      : `trf:bk:${params.booking.id}`;

    return withFinancialLock(idemKey, async () => {
      const existingList = await this.getTransfersByBookingId(params.booking.id);
      const existing = existingList.find(
        (t) =>
          (t.idempotency_key === idemKey ||
            (t.extension_id || null) === (params.ledger.extension_id || null)) &&
          t.transfer_status !== 'failed'
      );

      if (existing) {
        return existing;
      }

      const nowIso = new Date().toISOString();
      const routeAccount = await this.getOwnerRouteAccount(params.booking.provider_id);
      const cfg = getRazorpayRouteConfig();

      const baseRecord: OwnerTransferRecord = {
        id: crypto.randomUUID(),
        booking_id: params.booking.id,
        extension_id: params.ledger.extension_id || null,
        payment_ledger_id: params.ledger.id,
        owner_id: params.booking.provider_id,
        razorpay_payment_id: params.ledger.razorpay_payment_id,
        razorpay_linked_account_id: routeAccount?.razorpay_linked_account_id || null,
        razorpay_transfer_id: null,
        idempotency_key: idemKey,
        amount_paise: params.ledger.owner_share_paise,
        reversed_amount_paise: 0,
        transfer_status: 'pending_account',
        settlement_status: 'pending',
        on_hold: true,
        on_hold_until: null,
        razorpay_settlement_id: null,
        route_fee_paise: null,
        route_tax_paise: null,
        released_at: null,
        released_by: null,
        settled_at: null,
        failure_reason: null,
        created_at: nowIso,
        updated_at: nowIso,
      };

      if (params.ledger.owner_share_paise <= 0) {
        return this.saveTransferRecord({
          ...baseRecord,
          transfer_status: 'processed',
          settlement_status: 'settled',
          on_hold: false,
          settled_at: nowIso,
        });
      }

      // Check owner linked account activation before calling Razorpay
      if (
        !routeAccount ||
        routeAccount.activation_status !== 'ACTIVE' ||
        !routeAccount.razorpay_linked_account_id
      ) {
        const saved = await this.saveTransferRecord({
          ...baseRecord,
          transfer_status: 'pending_account',
          settlement_status: 'pending',
          on_hold: true,
          failure_reason: `Owner Route linked account is ${routeAccount?.activation_status || 'NOT_STARTED'}. Funds retained safely in pending settlement.`,
        });
        await commissionService.recordFinancialAudit({
          actor_id: null,
          actor_role: 'system',
          action: 'ROUTE_TRANSFER_DEFERRED_INACTIVE_ACCOUNT',
          entity_type: 'owner_transfer_records',
          entity_id: saved.id,
          new_values: {
            booking_id: params.booking.id,
            owner_id: params.booking.provider_id,
            amount_paise: saved.amount_paise,
            account_status: routeAccount?.activation_status || 'NOT_STARTED',
          },
          reason: 'Owner does not have an ACTIVE Razorpay Linked Account',
        });
        return saved;
      }

      if (!cfg.routeEnabled || (!cfg.isConfigured && !params.fetchFn)) {
        return this.saveTransferRecord({
          ...baseRecord,
          transfer_status: 'pending_route_approval',
          settlement_status: 'pending',
          on_hold: true,
          failure_reason: !cfg.routeEnabled
            ? 'Razorpay Route is awaiting activation/approval (RAZORPAY_ROUTE_ENABLED=false).'
            : 'Razorpay credentials not configured.',
        });
      }

      // Call Razorpay Payment Transfers API with on_hold: true
      const trfRes = await createRazorpayPaymentTransfer({
        razorpayPaymentId: params.ledger.razorpay_payment_id,
        linkedAccountId: routeAccount.razorpay_linked_account_id,
        amountPaise: params.ledger.owner_share_paise,
        onHold: true,
        idempotencyKey: idemKey,
        notes: {
          booking_id: params.booking.id,
          booking_reference: params.booking.booking_reference,
          owner_id: params.booking.provider_id,
          commission_pct: String(params.ledger.commission_percentage),
        },
        linkedAccountNotes: ['booking_reference'],
        fetchFn: params.fetchFn,
      });

      if (!trfRes.ok || !trfRes.transferId) {
        const nextStatus: RouteTransferStatus = trfRes.routeApprovalBlocked
          ? 'pending_route_approval'
          : 'failed';
        const saved = await this.saveTransferRecord({
          ...baseRecord,
          transfer_status: nextStatus,
          settlement_status: trfRes.routeApprovalBlocked ? 'pending' : 'failed',
          on_hold: true,
          failure_reason: trfRes.errorMessage || 'Razorpay Route transfer creation failed.',
        });
        await commissionService.recordFinancialAudit({
          actor_id: null,
          actor_role: 'system',
          action: trfRes.routeApprovalBlocked ? 'ROUTE_TRANSFER_BLOCKED_APPROVAL' : 'ROUTE_TRANSFER_FAILED',
          entity_type: 'owner_transfer_records',
          entity_id: saved.id,
          new_values: { errorCode: trfRes.errorCode, errorMessage: trfRes.errorMessage },
          reason: trfRes.errorMessage || 'Route transfer creation failed',
        });
        return saved;
      }

      const saved = await this.saveTransferRecord({
        ...baseRecord,
        razorpay_transfer_id: trfRes.transferId,
        transfer_status: (trfRes.status as RouteTransferStatus) || 'created',
        settlement_status: 'on_hold',
        on_hold: true,
        route_fee_paise: trfRes.feePaise ?? null,
        route_tax_paise: trfRes.taxPaise ?? null,
      });

      // Update payment_ledger with route fees if returned
      if (trfRes.feePaise !== null && trfRes.feePaise !== undefined) {
        const updatedLedger: PaymentLedgerRecord = {
          ...params.ledger,
          route_fee_paise: trfRes.feePaise,
          route_tax_paise: trfRes.taxPaise ?? 0,
          updated_at: nowIso,
        };
        getPaymentMemStore().paymentLedger.set(updatedLedger.razorpay_payment_id, updatedLedger);
        const supabase = this.getAdminClient();
        if (supabase) {
          await supabase
            .from('payment_ledger')
            .update({
              route_fee_paise: updatedLedger.route_fee_paise,
              route_tax_paise: updatedLedger.route_tax_paise,
              updated_at: nowIso,
            })
            .eq('id', updatedLedger.id);
        }
      }

      await commissionService.recordFinancialAudit({
        actor_id: null,
        actor_role: 'system',
        action: 'ROUTE_TRANSFER_CREATED_ON_HOLD',
        entity_type: 'owner_transfer_records',
        entity_id: saved.id,
        new_values: {
          razorpay_transfer_id: saved.razorpay_transfer_id,
          amount_paise: saved.amount_paise,
          on_hold: true,
        },
        reason: 'Created held Razorpay Route transfer on payment capture',
      });

      return saved;
    });
  }

  /**
   * Releases held owner Route transfers ONLY after verified booking completion.
   * Prevents double-release using per-transfer lock + released_at idempotency.
   * Never marks settlement_status = 'settled' until Razorpay confirms settlement.
   */
  async releaseOwnerTransferOnBookingCompletion(params: {
    booking: Booking;
    actorId?: string | null;
    actorRole: string;
    verificationSource: 'auto_checkout_cron' | 'customer_checkout_verified' | 'owner_confirmed_post_end' | 'admin_force_complete';
    fetchFn?: RazorpayFetchFn;
  }): Promise<{
    releasedCount: number;
    results: Array<{ transferId: string; status: string; released: boolean; error?: string }>;
  }> {
    if (params.booking.status !== 'completed') {
      return {
        releasedCount: 0,
        results: [{ transferId: '', status: 'blocked', released: false, error: 'Booking must be completed before releasing transfers.' }],
      };
    }

    if (params.booking.payment_status && !['captured', 'partially_refunded'].includes(params.booking.payment_status)) {
      return {
        releasedCount: 0,
        results: [{ transferId: '', status: 'blocked', released: false, error: 'Booking payment is not captured.' }],
      };
    }

    const transfers = await this.getTransfersByBookingId(params.booking.id);
    const results: Array<{ transferId: string; status: string; released: boolean; error?: string }> = [];
    let releasedCount = 0;

    for (const trf of transfers) {
      const res = await withFinancialLock(`release:${trf.id}`, async () => {
        // Re-fetch inside lock for concurrency safety
        const freshList = await this.getTransfersByBookingId(params.booking.id);
        const current = freshList.find((x) => x.id === trf.id) || trf;

        // Already released or reversed or zero remaining
        if (current.released_at || !current.on_hold) {
          return { transferId: current.id, status: current.settlement_status, released: false };
        }
        if (current.transfer_status === 'reversed' || current.reversed_amount_paise >= current.amount_paise) {
          return { transferId: current.id, status: 'reversed', released: false };
        }

        // If transfer was deferred due to inactive account or pending approval, attempt creation now if eligible
        let activeTransfer = current;
        if (
          !activeTransfer.razorpay_transfer_id &&
          (activeTransfer.transfer_status === 'pending_account' ||
            activeTransfer.transfer_status === 'pending_route_approval')
        ) {
          const routeAcc = await this.getOwnerRouteAccount(params.booking.provider_id);
          const cfg = getRazorpayRouteConfig();
          if (
            routeAcc?.activation_status === 'ACTIVE' &&
            routeAcc.razorpay_linked_account_id &&
            cfg.routeEnabled &&
            activeTransfer.razorpay_payment_id &&
            (cfg.isConfigured || params.fetchFn)
          ) {
            const createRes = await createRazorpayPaymentTransfer({
              razorpayPaymentId: activeTransfer.razorpay_payment_id,
              linkedAccountId: routeAcc.razorpay_linked_account_id,
              amountPaise: activeTransfer.amount_paise - activeTransfer.reversed_amount_paise,
              onHold: false,
              idempotencyKey: `${activeTransfer.idempotency_key}:rel`,
              notes: { booking_id: params.booking.id, booking_reference: params.booking.booking_reference },
              fetchFn: params.fetchFn,
            });
            if (!createRes.ok || !createRes.transferId) {
              const savedErr = await this.saveTransferRecord({
                ...activeTransfer,
                failure_reason: createRes.errorMessage || 'Failed to create Route transfer at completion.',
                updated_at: new Date().toISOString(),
              });
              return { transferId: savedErr.id, status: savedErr.transfer_status, released: false, error: createRes.errorMessage };
            }

            const nowIso = new Date().toISOString();
            const isSettled = createRes.settlementStatus === 'settled';
            const saved = await this.saveTransferRecord({
              ...activeTransfer,
              razorpay_linked_account_id: routeAcc.razorpay_linked_account_id,
              razorpay_transfer_id: createRes.transferId,
              transfer_status: (createRes.status as RouteTransferStatus) || 'processed',
              settlement_status: isSettled ? 'settled' : 'processing',
              on_hold: false,
              released_at: nowIso,
              released_by: params.actorId || null,
              settled_at: isSettled ? nowIso : null,
              failure_reason: null,
              updated_at: nowIso,
            });
            releasedCount++;
            return { transferId: saved.id, status: saved.settlement_status, released: true };
          }

          return {
            transferId: activeTransfer.id,
            status: activeTransfer.transfer_status,
            released: false,
            error: activeTransfer.failure_reason || 'Route linked account or approval pending.',
          };
        }

        if (!activeTransfer.razorpay_transfer_id) {
          return {
            transferId: activeTransfer.id,
            status: activeTransfer.transfer_status,
            released: false,
            error: 'Missing Razorpay transfer ID.',
          };
        }

        const relRes = await releaseRazorpayTransferHold({
          razorpayTransferId: activeTransfer.razorpay_transfer_id,
          fetchFn: params.fetchFn,
        });

        if (!relRes.ok) {
          const savedErr = await this.saveTransferRecord({
            ...activeTransfer,
            failure_reason: relRes.errorMessage || 'Failed to release Razorpay Route hold.',
            updated_at: new Date().toISOString(),
          });
          await commissionService.recordFinancialAudit({
            actor_id: params.actorId || null,
            actor_role: params.actorRole,
            action: 'ROUTE_TRANSFER_RELEASE_FAILED',
            entity_type: 'owner_transfer_records',
            entity_id: savedErr.id,
            new_values: { error: relRes.errorMessage },
            reason: `Verification source: ${params.verificationSource}`,
          });
          return {
            transferId: savedErr.id,
            status: savedErr.settlement_status,
            released: false,
            error: relRes.errorMessage,
          };
        }

        const nowIso = new Date().toISOString();
        const isSettled = relRes.settlementStatus === 'settled';
        const saved = await this.saveTransferRecord({
          ...activeTransfer,
          transfer_status: (relRes.status as RouteTransferStatus) || activeTransfer.transfer_status,
          // Never show settled merely because release API was called — only if Razorpay explicitly confirms settled
          settlement_status: isSettled ? 'settled' : 'processing',
          on_hold: false,
          released_at: nowIso,
          released_by: params.actorId || null,
          settled_at: isSettled ? nowIso : null,
          razorpay_settlement_id: relRes.settlementId || activeTransfer.razorpay_settlement_id,
          failure_reason: null,
          updated_at: nowIso,
        });

        await commissionService.recordFinancialAudit({
          actor_id: params.actorId || null,
          actor_role: params.actorRole,
          action: 'ROUTE_TRANSFER_HOLD_RELEASED',
          entity_type: 'owner_transfer_records',
          entity_id: saved.id,
          previous_values: { on_hold: true, settlement_status: activeTransfer.settlement_status },
          new_values: {
            on_hold: false,
            settlement_status: saved.settlement_status,
            verification_source: params.verificationSource,
          },
          reason: `Booking completed (${params.verificationSource})`,
        });

        releasedCount++;
        return { transferId: saved.id, status: saved.settlement_status, released: true };
      });

      results.push(res);
    }

    return { releasedCount, results };
  }

  // ------------------------------------------------------------------
  // 4. REFUND & TRANSFER REVERSAL COORDINATION
  // ------------------------------------------------------------------
  async getReversalsByBookingId(bookingId: string): Promise<TransferReversalRecord[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('transfer_reversals')
          .select('*')
          .eq('booking_id', ensureValidUuid(bookingId))
          .order('created_at', { ascending: false });
        if (!error && data) return data as TransferReversalRecord[];
      } catch {}
    }
    return Array.from(getPaymentMemStore().reversals.values()).filter((r) => r.booking_id === bookingId);
  }

  async getAllReversals(limit = 500): Promise<TransferReversalRecord[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('transfer_reversals')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(limit);
        if (!error && data) return data as TransferReversalRecord[];
      } catch {}
    }
    return Array.from(getPaymentMemStore().reversals.values()).slice(0, limit);
  }

  private async saveTransferReversal(rev: TransferReversalRecord): Promise<TransferReversalRecord> {
    getPaymentMemStore().reversals.set(rev.id, rev);
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('transfer_reversals')
          .upsert(
            {
              id: rev.id,
              transfer_record_id: ensureValidUuid(rev.transfer_record_id),
              refund_id: rev.refund_id ? ensureValidUuid(rev.refund_id) : null,
              booking_id: ensureValidUuid(rev.booking_id),
              razorpay_transfer_id: rev.razorpay_transfer_id,
              razorpay_reversal_id: rev.razorpay_reversal_id || null,
              amount_paise: rev.amount_paise,
              status: rev.status,
              idempotency_key: rev.idempotency_key,
              failure_reason: rev.failure_reason || null,
              updated_at: rev.updated_at,
            },
            { onConflict: 'idempotency_key' }
          )
          .select()
          .maybeSingle();
        if (!error && data) {
          getPaymentMemStore().reversals.set(data.id, data as TransferReversalRecord);
          return data as TransferReversalRecord;
        }
      } catch (err: any) {
        console.warn('[MarketplacePaymentService] saveTransferReversal notice:', err?.message);
      }
    }
    return rev;
  }

  /**
   * Reverses owner Route transfer(s) proportionally or in full before/alongside customer refund.
   * Prevents reversing the owner share twice.
   */
  async reverseOwnerTransfersForRefund(params: {
    booking: Booking;
    refundId?: string | null;
    refundAmountPaise: number;
    idempotencyKey: string;
    actorId: string;
    actorRole: string;
    fetchFn?: RazorpayFetchFn;
  }): Promise<{
    success: boolean;
    reversals: TransferReversalRecord[];
    error?: string;
  }> {
    const transfers = await this.getTransfersByBookingId(params.booking.id);
    if (transfers.length === 0) {
      return { success: true, reversals: [] };
    }

    const grossPaise =
      params.booking.gross_amount_paise || inrToPaise(params.booking.total_amount || 0);
    const reversals: TransferReversalRecord[] = [];

    for (const trf of transfers) {
      if (trf.transfer_status === 'failed') continue;
      const remainingPaise = trf.amount_paise - trf.reversed_amount_paise;
      if (remainingPaise <= 0) continue;

      const revIdemKey = `rev:${params.idempotencyKey}:${trf.id}`;
      const existingRev = (await this.getReversalsByBookingId(params.booking.id)).find(
        (r) => r.idempotency_key === revIdemKey
      );
      if (existingRev) {
        reversals.push(existingRev);
        continue;
      }

      // Calculate proportional owner share to reverse (clamped to remainingPaise)
      const targetReversePaise =
        grossPaise > 0 && params.refundAmountPaise < grossPaise
          ? Math.min(remainingPaise, Math.round((params.refundAmountPaise * trf.amount_paise) / grossPaise))
          : remainingPaise;

      if (targetReversePaise <= 0) continue;

      const nowIso = new Date().toISOString();

      // If transfer was never dispatched to Razorpay (pending_account / pending_route_approval), cancel/reverse locally
      if (!trf.razorpay_transfer_id) {
        const nextReversed = trf.reversed_amount_paise + targetReversePaise;
        await this.saveTransferRecord({
          ...trf,
          reversed_amount_paise: nextReversed,
          transfer_status: nextReversed >= trf.amount_paise ? 'reversed' : 'partially_reversed',
          settlement_status: nextReversed >= trf.amount_paise ? 'reversed' : trf.settlement_status,
          on_hold: true,
          failure_reason: 'Reversed locally prior to Route dispatch due to refund',
          updated_at: nowIso,
        });
        continue;
      }

      // Call Razorpay Transfer Reversal API
      const apiRes = await reverseRazorpayTransfer({
        razorpayTransferId: trf.razorpay_transfer_id,
        amountPaise: targetReversePaise,
        idempotencyKey: revIdemKey,
        notes: {
          booking_id: params.booking.id,
          refund_id: params.refundId || '',
        },
        fetchFn: params.fetchFn,
      });

      const revRecord = await this.saveTransferReversal({
        id: crypto.randomUUID(),
        transfer_record_id: trf.id,
        refund_id: params.refundId || null,
        booking_id: params.booking.id,
        razorpay_transfer_id: trf.razorpay_transfer_id,
        razorpay_reversal_id: apiRes.reversalId || null,
        amount_paise: targetReversePaise,
        status: apiRes.ok ? (apiRes.status || 'processed') : 'failed',
        idempotency_key: revIdemKey,
        failure_reason: apiRes.ok ? null : (apiRes.errorMessage || 'Transfer reversal failed'),
        created_at: nowIso,
        updated_at: nowIso,
      });
      reversals.push(revRecord);

      if (!apiRes.ok) {
        await commissionService.recordFinancialAudit({
          actor_id: params.actorId,
          actor_role: params.actorRole,
          action: 'ROUTE_TRANSFER_REVERSAL_FAILED',
          entity_type: 'transfer_reversals',
          entity_id: revRecord.id,
          new_values: { error: apiRes.errorMessage, amount_paise: targetReversePaise },
          reason: 'Transfer reversal failed during refund initiation',
        });
        return {
          success: false,
          reversals,
          error: apiRes.errorMessage || 'Failed to reverse owner Route transfer before customer refund.',
        };
      }

      const nextReversed = trf.reversed_amount_paise + targetReversePaise;
      await this.saveTransferRecord({
        ...trf,
        reversed_amount_paise: nextReversed,
        transfer_status: nextReversed >= trf.amount_paise ? 'reversed' : 'partially_reversed',
        settlement_status: nextReversed >= trf.amount_paise ? 'reversed' : trf.settlement_status,
        updated_at: nowIso,
      });

      await commissionService.recordFinancialAudit({
        actor_id: params.actorId,
        actor_role: params.actorRole,
        action: 'ROUTE_TRANSFER_REVERSED',
        entity_type: 'transfer_reversals',
        entity_id: revRecord.id,
        new_values: {
          razorpay_transfer_id: trf.razorpay_transfer_id,
          razorpay_reversal_id: revRecord.razorpay_reversal_id,
          amount_paise: targetReversePaise,
        },
        reason: 'Reversed owner transfer share for customer refund',
      });
    }

    return { success: true, reversals };
  }

  // ------------------------------------------------------------------
  // 5. DURABLE WEBHOOK INBOX & ROUTE EVENT HANDLERS
  // ------------------------------------------------------------------
  async acceptWebhookEvent(params: {
    razorpayEventId: string;
    eventType: string;
    entityId?: string | null;
    payload: Record<string, unknown>;
    signatureVerified: boolean;
  }): Promise<{ accepted: boolean; duplicate: boolean; record: WebhookEventInboxRecord }> {
    const mem = getPaymentMemStore();
    const existingMem = mem.webhookInbox.get(params.razorpayEventId);
    if (existingMem && existingMem.processing_status === 'processed') {
      return { accepted: true, duplicate: true, record: existingMem };
    }

    const nowIso = new Date().toISOString();
    const record: WebhookEventInboxRecord = {
      id: existingMem?.id || crypto.randomUUID(),
      razorpay_event_id: params.razorpayEventId,
      event_type: params.eventType,
      entity_id: params.entityId || null,
      payload: params.payload,
      signature_verified: params.signatureVerified,
      processing_status: 'received',
      processing_attempts: (existingMem?.processing_attempts || 0) + 1,
      last_error: null,
      received_at: existingMem?.received_at || nowIso,
      processed_at: null,
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data: existingDb } = await supabase
          .from('webhook_event_inbox')
          .select('*')
          .eq('razorpay_event_id', params.razorpayEventId)
          .maybeSingle();

        if (existingDb) {
          if (existingDb.processing_status === 'processed') {
            mem.webhookInbox.set(params.razorpayEventId, existingDb as WebhookEventInboxRecord);
            return { accepted: true, duplicate: true, record: existingDb as WebhookEventInboxRecord };
          }
          const { data: upd } = await supabase
            .from('webhook_event_inbox')
            .update({
              processing_attempts: Number(existingDb.processing_attempts || 0) + 1,
              processing_status: 'processing',
            })
            .eq('id', existingDb.id)
            .select()
            .maybeSingle();
          const finalRec = (upd || existingDb) as WebhookEventInboxRecord;
          mem.webhookInbox.set(params.razorpayEventId, finalRec);
          return { accepted: true, duplicate: false, record: finalRec };
        }

        const { data: ins, error } = await supabase
          .from('webhook_event_inbox')
          .insert({
            id: record.id,
            razorpay_event_id: record.razorpay_event_id,
            event_type: record.event_type,
            entity_id: record.entity_id,
            payload: record.payload,
            signature_verified: record.signature_verified,
            processing_status: 'processing',
            processing_attempts: 1,
          })
          .select()
          .maybeSingle();

        if (error && error.code === '23505') {
          return { accepted: true, duplicate: true, record };
        }
        if (ins) {
          mem.webhookInbox.set(params.razorpayEventId, ins as WebhookEventInboxRecord);
          return { accepted: true, duplicate: false, record: ins as WebhookEventInboxRecord };
        }
      } catch (err: any) {
        console.warn('[MarketplacePaymentService] acceptWebhookEvent DB notice:', err?.message);
      }
    }

    mem.webhookInbox.set(params.razorpayEventId, record);
    return { accepted: true, duplicate: Boolean(existingMem), record };
  }

  async finalizeWebhookEvent(params: {
    razorpayEventId: string;
    status: 'processed' | 'failed' | 'ignored';
    lastError?: string | null;
  }): Promise<void> {
    const nowIso = new Date().toISOString();
    const mem = getPaymentMemStore();
    const existing = mem.webhookInbox.get(params.razorpayEventId);
    if (existing) {
      mem.webhookInbox.set(params.razorpayEventId, {
        ...existing,
        processing_status: params.status,
        last_error: params.lastError || null,
        processed_at: params.status === 'processed' || params.status === 'ignored' ? nowIso : null,
      });
    }

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        await supabase
          .from('webhook_event_inbox')
          .update({
            processing_status: params.status,
            last_error: params.lastError || null,
            processed_at: params.status === 'processed' || params.status === 'ignored' ? nowIso : null,
          })
          .eq('razorpay_event_id', params.razorpayEventId);
      } catch {}
    }
  }

  async getWebhookInboxEvents(limit = 200): Promise<WebhookEventInboxRecord[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('webhook_event_inbox')
          .select('*')
          .order('received_at', { ascending: false })
          .limit(limit);
        if (!error && data) return data as WebhookEventInboxRecord[];
      } catch {}
    }
    return Array.from(getPaymentMemStore().webhookInbox.values())
      .sort((a, b) => new Date(b.received_at).getTime() - new Date(a.received_at).getTime())
      .slice(0, limit);
  }

  /**
   * Handles Razorpay Route transfer, settlement, and linked-account webhooks idempotently
   * and resilient to out-of-order delivery.
   */
  async handleRazorpayRouteWebhook(payload: any): Promise<{ handled: boolean; status: string }> {
    const event = String(payload?.event || '');
    const nowIso = new Date().toISOString();

    // 1. Linked Account product lifecycle webhooks
    if (event.startsWith('product.route.') || event.startsWith('account.')) {
      const accountId =
        payload?.account_id ||
        payload?.payload?.product?.entity?.account_id ||
        payload?.payload?.account?.entity?.id;
      const prodEntity = payload?.payload?.product?.entity;
      const accEntity = payload?.payload?.account?.entity;

      if (!accountId) {
        return { handled: false, status: 'ignored_missing_account_id' };
      }

      const allAccounts = await this.getAllOwnerRouteAccounts();
      const matched = allAccounts.find((a) => a.razorpay_linked_account_id === accountId);
      if (!matched) {
        return { handled: true, status: 'ignored_unknown_linked_account' };
      }

      const mapped = mapRazorpayStatusToParkXora({
        accountStatus: accEntity?.status,
        productActivationStatus:
          prodEntity?.activation_status ||
          (event === 'product.route.activated'
            ? 'activated'
            : event === 'product.route.under_review'
              ? 'under_review'
              : event === 'product.route.needs_clarification'
                ? 'needs_clarification'
                : event === 'product.route.rejected'
                  ? 'rejected'
                  : event === 'product.route.suspended'
                    ? 'suspended'
                    : undefined),
        hasLinkedAccountId: true,
      });

      await this.saveOwnerRouteAccount({
        ...matched,
        razorpay_product_id: prodEntity?.id || matched.razorpay_product_id,
        onboarding_status: mapped,
        activation_status: mapped,
        razorpay_raw_status: String(prodEntity?.activation_status || accEntity?.status || event),
        requirements_pending: Array.isArray(prodEntity?.fields_pending)
          ? prodEntity.fields_pending
          : matched.requirements_pending,
        last_synced_at: nowIso,
        updated_at: nowIso,
      });

      return { handled: true, status: `route_account_${mapped.toLowerCase()}` };
    }

    // 2. Transfer lifecycle webhooks: transfer.created, transfer.processed, transfer.failed, transfer.reversed
    if (event.startsWith('transfer.')) {
      const trfEntity = payload?.payload?.transfer?.entity;
      const transferId = trfEntity?.id ? String(trfEntity.id) : null;
      const idemKey = trfEntity?.notes?.idempotency_key ? String(trfEntity.notes.idempotency_key) : null;
      if (!transferId && !idemKey) {
        return { handled: false, status: 'ignored_missing_transfer_id' };
      }

      const allTransfers = await this.getAllTransfers(1000);
      const matched = allTransfers.find(
        (t) => (transferId && t.razorpay_transfer_id === transferId) || (idemKey && t.idempotency_key === idemKey)
      );
      if (!matched) {
        return { handled: true, status: 'ignored_unknown_transfer' };
      }

      const rawSettlement = String(trfEntity?.settlement_status || '').toLowerCase();
      const onHold = trfEntity?.on_hold !== undefined ? Boolean(trfEntity.on_hold) : matched.on_hold;

      // Out-of-order protection: do not regress settled/reversed transfers back to created/pending
      let nextTransferStatus: RouteTransferStatus = matched.transfer_status;
      if (event === 'transfer.reversed') {
        nextTransferStatus = 'reversed';
      } else if (event === 'transfer.failed') {
        nextTransferStatus = matched.transfer_status === 'reversed' ? 'reversed' : 'failed';
      } else if (event === 'transfer.processed') {
        nextTransferStatus = matched.transfer_status === 'reversed' ? 'reversed' : 'processed';
      } else if (event === 'transfer.created' && matched.transfer_status === 'pending_account') {
        nextTransferStatus = 'created';
      }

      let nextSettlementStatus: RouteSettlementStatus = matched.settlement_status;
      if (event === 'transfer.reversed') {
        nextSettlementStatus = 'reversed';
      } else if (event === 'transfer.failed') {
        nextSettlementStatus = 'failed';
      } else if (rawSettlement === 'settled') {
        nextSettlementStatus = 'settled';
      } else if (onHold) {
        nextSettlementStatus = 'on_hold';
      } else if (event === 'transfer.processed') {
        nextSettlementStatus = rawSettlement === 'settled' ? 'settled' : 'processing';
      }

      await this.saveTransferRecord({
        ...matched,
        razorpay_transfer_id: transferId || matched.razorpay_transfer_id,
        transfer_status: nextTransferStatus,
        settlement_status: nextSettlementStatus,
        on_hold: onHold,
        route_fee_paise:
          trfEntity?.fees !== undefined && trfEntity?.fees !== null ? Number(trfEntity.fees) : matched.route_fee_paise,
        route_tax_paise:
          trfEntity?.tax !== undefined && trfEntity?.tax !== null ? Number(trfEntity.tax) : matched.route_tax_paise,
        razorpay_settlement_id: trfEntity?.recipient_settlement_id
          ? String(trfEntity.recipient_settlement_id)
          : matched.razorpay_settlement_id,
        settled_at: nextSettlementStatus === 'settled' ? matched.settled_at || nowIso : matched.settled_at,
        failure_reason:
          event === 'transfer.failed'
            ? String(trfEntity?.error?.description || trfEntity?.error_description || 'Transfer failed on Razorpay Route')
            : matched.failure_reason,
        updated_at: nowIso,
      });

      return { handled: true, status: `transfer_webhook_${nextTransferStatus}` };
    }

    // 3. Settlement processed webhook
    if (event === 'settlement.processed') {
      const settlementEntity = payload?.payload?.settlement?.entity;
      const settlementId = settlementEntity?.id ? String(settlementEntity.id) : null;
      const accountId = payload?.account_id ? String(payload.account_id) : null;

      const allTransfers = await this.getAllTransfers(1000);
      let updatedCount = 0;

      for (const trf of allTransfers) {
        const directTransferMatch =
          (settlementEntity?.transfer_id &&
            trf.razorpay_transfer_id === String(settlementEntity.transfer_id)) ||
          (Array.isArray(settlementEntity?.transfers) &&
            trf.razorpay_transfer_id &&
            settlementEntity.transfers.includes(trf.razorpay_transfer_id));
        const matchesSettlement = settlementId && trf.razorpay_settlement_id === settlementId;
        const matchesAccountProcessing =
          accountId &&
          trf.razorpay_linked_account_id === accountId &&
          !trf.on_hold &&
          trf.settlement_status === 'processing';

        if (directTransferMatch || matchesSettlement || matchesAccountProcessing) {
          await this.saveTransferRecord({
            ...trf,
            razorpay_settlement_id: settlementId || trf.razorpay_settlement_id,
            settlement_status: 'settled',
            settled_at: trf.settled_at || nowIso,
            updated_at: nowIso,
          });
          updatedCount++;
        }
      }

      return { handled: true, status: `settlement_processed_updated_${updatedCount}` };
    }

    return { handled: false, status: 'not_route_event' };
  }

  // ------------------------------------------------------------------
  // 6. FINANCIAL RECONCILIATION ENGINE
  // ------------------------------------------------------------------
  async getReconciliationRuns(limit = 20): Promise<ReconciliationRunRecord[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('reconciliation_runs')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(limit);
        if (!error && data) return data as ReconciliationRunRecord[];
      } catch {}
    }
    return getPaymentMemStore().reconciliationRuns.slice(0, limit);
  }

  async getReconciliationDiscrepancies(statusFilter?: 'open' | 'acknowledged' | 'resolved' | 'all'): Promise<ReconciliationDiscrepancyRecord[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        let query = supabase
          .from('reconciliation_discrepancies')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(300);
        if (statusFilter && statusFilter !== 'all') {
          query = query.eq('status', statusFilter);
        }
        const { data, error } = await query;
        if (!error && data) return data as ReconciliationDiscrepancyRecord[];
      } catch {}
    }
    return Array.from(getPaymentMemStore().reconciliationDiscrepancies.values())
      .filter((d) => !statusFilter || statusFilter === 'all' || d.status === statusFilter)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  async runFinancialReconciliation(params: {
    actorId: string;
    actorRole: string;
    verifyWithRazorpayApi?: boolean;
    fetchFn?: RazorpayFetchFn;
  }): Promise<{
    run: ReconciliationRunRecord;
    discrepancies: ReconciliationDiscrepancyRecord[];
  }> {
    const [bookings, ledgerRows, transfers, reversals] = await Promise.all([
      repository.getAllBookings(1000),
      this.getAllPaymentLedger(1000),
      this.getAllTransfers(1000),
      this.getAllReversals(1000),
    ]);

    const runId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const detected: ReconciliationDiscrepancyRecord[] = [];
    const cfg = getRazorpayRouteConfig();

    const addDiscrepancy = (
      item: Omit<ReconciliationDiscrepancyRecord, 'id' | 'run_id' | 'status' | 'created_at' | 'updated_at'>
    ) => {
      detected.push({
        id: crypto.randomUUID(),
        run_id: runId,
        status: 'open',
        created_at: nowIso,
        updated_at: nowIso,
        ...item,
      });
    };

    const ledgerByBooking = new Map<string, PaymentLedgerRecord[]>();
    for (const l of ledgerRows) {
      const arr = ledgerByBooking.get(l.booking_id) || [];
      arr.push(l);
      ledgerByBooking.set(l.booking_id, arr);
    }

    const transfersByBooking = new Map<string, OwnerTransferRecord[]>();
    for (const t of transfers) {
      const arr = transfersByBooking.get(t.booking_id) || [];
      arr.push(t);
      transfersByBooking.set(t.booking_id, arr);
    }

    // 1. Booking vs Payment Ledger checks
    for (const b of bookings) {
      const bLedger = (ledgerByBooking.get(b.id) || []).filter((l) => l.entry_kind === 'payment');
      const bTransfers = (transfersByBooking.get(b.id) || []).filter((t) => !t.extension_id);

      const hasCaptured = bLedger.some((l) => l.payment_status === 'captured');
      const isConfirmed = ['confirmed', 'active', 'completed'].includes(b.status);

      if (hasCaptured && !isConfirmed && !b.status.includes('cancelled') && b.status !== 'expired') {
        addDiscrepancy({
          discrepancy_type: 'PAYMENT_CAPTURED_BOOKING_NOT_CONFIRMED',
          severity: 'critical',
          booking_id: b.id,
          razorpay_payment_id: bLedger[0]?.razorpay_payment_id || null,
          expected_paise: bLedger[0]?.gross_amount_paise ?? null,
          actual_paise: null,
          details: `Payment captured (${bLedger[0]?.razorpay_payment_id}) for booking ${b.booking_reference}, but booking status is '${b.status}'.`,
        });
      }

      if (isConfirmed && !hasCaptured && b.payment_status !== 'captured') {
        addDiscrepancy({
          discrepancy_type: 'BOOKING_CONFIRMED_WITHOUT_CAPTURED_PAYMENT',
          severity: 'critical',
          booking_id: b.id,
          expected_paise: b.gross_amount_paise || inrToPaise(b.total_amount || 0),
          actual_paise: 0,
          details: `Booking ${b.booking_reference} is '${b.status}' without a captured payment ledger record.`,
        });
      }

      if (bLedger.length > 1) {
        addDiscrepancy({
          discrepancy_type: 'DUPLICATE_PAYMENT_FOR_BOOKING',
          severity: 'high',
          booking_id: b.id,
          razorpay_payment_id: bLedger.map((x) => x.razorpay_payment_id).join(', '),
          expected_paise: bLedger[0].gross_amount_paise,
          actual_paise: bLedger.reduce((s, x) => s + x.gross_amount_paise, 0),
          details: `Booking ${b.booking_reference} has ${bLedger.length} initial payment captures.`,
        });
      }

      if (hasCaptured && bTransfers.length === 0) {
        addDiscrepancy({
          discrepancy_type: 'MISSING_OWNER_TRANSFER',
          severity: 'high',
          booking_id: b.id,
          razorpay_payment_id: bLedger[0]?.razorpay_payment_id || null,
          expected_paise: bLedger[0]?.owner_share_paise ?? null,
          actual_paise: 0,
          details: `Captured payment for booking ${b.booking_reference} has no owner_transfer_records row.`,
        });
      }

      const activeTransfers = bTransfers.filter((t) => t.transfer_status !== 'failed');
      if (activeTransfers.length > 1) {
        addDiscrepancy({
          discrepancy_type: 'DUPLICATE_OWNER_TRANSFER',
          severity: 'critical',
          booking_id: b.id,
          razorpay_transfer_id: activeTransfers.map((t) => t.razorpay_transfer_id || t.id).join(', '),
          expected_paise: bLedger[0]?.owner_share_paise ?? null,
          actual_paise: activeTransfers.reduce((s, t) => s + t.amount_paise, 0),
          details: `Booking ${b.booking_reference} has ${activeTransfers.length} active owner transfer records.`,
        });
      }

      if (bLedger[0]) {
        const expectedSplit = calculateMarketplaceSplitPaise(
          bLedger[0].gross_amount_paise,
          bLedger[0].commission_percentage
        );
        if (
          bLedger[0].platform_commission_paise !== expectedSplit.platformCommissionPaise ||
          bLedger[0].owner_share_paise !== expectedSplit.ownerSharePaise
        ) {
          addDiscrepancy({
            discrepancy_type: 'COMMISSION_CALCULATION_MISMATCH',
            severity: 'critical',
            booking_id: b.id,
            razorpay_payment_id: bLedger[0].razorpay_payment_id,
            expected_paise: expectedSplit.platformCommissionPaise,
            actual_paise: bLedger[0].platform_commission_paise,
            details: `Commission math mismatch on ${b.booking_reference}: stored ${bLedger[0].platform_commission_paise} vs expected ${expectedSplit.platformCommissionPaise}.`,
          });
        }

        if (bTransfers[0] && bTransfers[0].amount_paise !== bLedger[0].owner_share_paise) {
          addDiscrepancy({
            discrepancy_type: 'TRANSFER_AMOUNT_MISMATCH',
            severity: 'critical',
            booking_id: b.id,
            razorpay_payment_id: bLedger[0].razorpay_payment_id,
            razorpay_transfer_id: bTransfers[0].razorpay_transfer_id || null,
            expected_paise: bLedger[0].owner_share_paise,
            actual_paise: bTransfers[0].amount_paise,
            details: `Transfer amount (${bTransfers[0].amount_paise}p) differs from owner share (${bLedger[0].owner_share_paise}p).`,
          });
        }
      }
    }

    // 2. Transfer status & settlement aging checks (+ optional Razorpay API verification)
    const staleThresholdMs = 72 * 3600_000;
    for (const trf of transfers) {
      if (trf.transfer_status === 'failed') {
        addDiscrepancy({
          discrepancy_type: 'FAILED_OWNER_TRANSFER',
          severity: 'high',
          booking_id: trf.booking_id,
          razorpay_payment_id: trf.razorpay_payment_id || null,
          razorpay_transfer_id: trf.razorpay_transfer_id || null,
          expected_paise: trf.amount_paise,
          actual_paise: 0,
          details: trf.failure_reason || `Transfer ${trf.id} failed.`,
        });
      }

      if (
        !trf.on_hold &&
        trf.settlement_status === 'processing' &&
        trf.released_at &&
        Date.now() - new Date(trf.released_at).getTime() > staleThresholdMs
      ) {
        addDiscrepancy({
          discrepancy_type: 'SETTLEMENT_PENDING_BEYOND_SLA',
          severity: 'medium',
          booking_id: trf.booking_id,
          razorpay_transfer_id: trf.razorpay_transfer_id || null,
          expected_paise: trf.amount_paise,
          actual_paise: null,
          details: `Transfer ${trf.razorpay_transfer_id || trf.id} released at ${trf.released_at} is still '${trf.settlement_status}' beyond 72h.`,
        });
      }

      if (params.verifyWithRazorpayApi && trf.razorpay_transfer_id && (cfg.isConfigured || params.fetchFn)) {
        const live = await fetchRazorpayTransfer({
          razorpayTransferId: trf.razorpay_transfer_id,
          fetchFn: params.fetchFn,
        });
        if (live.ok && live.amountPaise !== undefined && live.amountPaise !== trf.amount_paise) {
          addDiscrepancy({
            discrepancy_type: 'RAZORPAY_TRANSFER_AMOUNT_MISMATCH',
            severity: 'critical',
            booking_id: trf.booking_id,
            razorpay_transfer_id: trf.razorpay_transfer_id,
            expected_paise: trf.amount_paise,
            actual_paise: live.amountPaise,
            details: `Razorpay reports transfer ${trf.razorpay_transfer_id} amount ${live.amountPaise}p vs ledger ${trf.amount_paise}p.`,
          });
        }
      }
    }

    // 3. Optional live Razorpay Payment check
    if (params.verifyWithRazorpayApi && (cfg.isConfigured || params.fetchFn)) {
      for (const l of ledgerRows.slice(0, 50)) {
        const payRes = await fetchRazorpayPayment({
          paymentId: l.razorpay_payment_id,
          fetchFn: params.fetchFn,
        });
        if (payRes.ok && payRes.payment) {
          if (payRes.payment.amount !== l.gross_amount_paise) {
            addDiscrepancy({
              discrepancy_type: 'RAZORPAY_PAYMENT_AMOUNT_MISMATCH',
              severity: 'critical',
              booking_id: l.booking_id,
              razorpay_payment_id: l.razorpay_payment_id,
              expected_paise: l.gross_amount_paise,
              actual_paise: payRes.payment.amount,
              details: `Razorpay payment ${l.razorpay_payment_id} captured ${payRes.payment.amount}p vs ledger ${l.gross_amount_paise}p.`,
            });
          }
          if (l.payment_status === 'refunded' && payRes.payment.status !== 'refunded') {
            addDiscrepancy({
              discrepancy_type: 'REFUND_STATUS_MISMATCH',
              severity: 'high',
              booking_id: l.booking_id,
              razorpay_payment_id: l.razorpay_payment_id,
              details: `Ledger shows refunded for ${l.razorpay_payment_id}, but Razorpay payment status is '${payRes.payment.status}'.`,
            });
          }
        }
      }
    }

    const run: ReconciliationRunRecord = {
      id: runId,
      run_by: params.actorId,
      status: 'completed',
      checked_payments: ledgerRows.length,
      checked_transfers: transfers.length,
      discrepancy_count: detected.length,
      summary: {
        bookingsScanned: bookings.length,
        reversalsScanned: reversals.length,
        verifiedWithGateway: Boolean(params.verifyWithRazorpayApi),
      },
      created_at: nowIso,
    };

    const mem = getPaymentMemStore();
    mem.reconciliationRuns.unshift(run);
    for (const d of detected) {
      mem.reconciliationDiscrepancies.set(d.id, d);
    }

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        await supabase.from('reconciliation_runs').insert({
          id: run.id,
          run_by: ensureValidUuid(params.actorId),
          status: run.status,
          checked_payments: run.checked_payments,
          checked_transfers: run.checked_transfers,
          discrepancy_count: run.discrepancy_count,
          summary: run.summary,
        });

        if (detected.length > 0) {
          await supabase.from('reconciliation_discrepancies').insert(
            detected.map((d) => ({
              id: d.id,
              run_id: run.id,
              discrepancy_type: d.discrepancy_type,
              severity: d.severity,
              booking_id: d.booking_id ? ensureValidUuid(d.booking_id) : null,
              razorpay_payment_id: d.razorpay_payment_id || null,
              razorpay_transfer_id: d.razorpay_transfer_id || null,
              expected_paise: d.expected_paise ?? null,
              actual_paise: d.actual_paise ?? null,
              details: d.details,
              status: d.status,
            }))
          );
        }
      } catch (err: any) {
        console.warn('[MarketplacePaymentService] reconciliation DB save notice:', err?.message);
      }
    }

    await commissionService.recordFinancialAudit({
      actor_id: params.actorId,
      actor_role: params.actorRole,
      action: 'FINANCIAL_RECONCILIATION_RUN',
      entity_type: 'reconciliation_runs',
      entity_id: run.id,
      new_values: {
        checked_payments: run.checked_payments,
        checked_transfers: run.checked_transfers,
        discrepancy_count: run.discrepancy_count,
      },
      reason: 'Admin ran marketplace financial reconciliation',
    });

    return { run, discrepancies: detected };
  }

  async resolveDiscrepancy(params: {
    discrepancyId: string;
    actorId: string;
    actorRole: string;
    status: 'acknowledged' | 'resolved';
    resolutionNote: string;
  }): Promise<{ success: boolean; discrepancy?: ReconciliationDiscrepancyRecord; error?: string }> {
    const cleanNote = (params.resolutionNote || '').trim();
    if (cleanNote.length < 5) {
      return { success: false, error: 'Resolution note (min 5 characters) is mandatory for audit traceability.' };
    }

    const mem = getPaymentMemStore();
    let existing = mem.reconciliationDiscrepancies.get(params.discrepancyId) || null;
    const supabase = this.getAdminClient();
    if (!existing && supabase) {
      const { data } = await supabase
        .from('reconciliation_discrepancies')
        .select('*')
        .eq('id', ensureValidUuid(params.discrepancyId))
        .maybeSingle();
      if (data) existing = data as ReconciliationDiscrepancyRecord;
    }

    if (!existing) {
      return { success: false, error: 'Reconciliation discrepancy not found.' };
    }

    const nowIso = new Date().toISOString();
    const updated: ReconciliationDiscrepancyRecord = {
      ...existing,
      status: params.status,
      resolution_note: cleanNote,
      resolved_by: params.actorId,
      resolved_at: nowIso,
      updated_at: nowIso,
    };

    mem.reconciliationDiscrepancies.set(updated.id, updated);
    if (supabase) {
      await supabase
        .from('reconciliation_discrepancies')
        .update({
          status: updated.status,
          resolution_note: updated.resolution_note,
          resolved_by: ensureValidUuid(params.actorId),
          resolved_at: nowIso,
          updated_at: nowIso,
        })
        .eq('id', ensureValidUuid(updated.id));
    }

    await commissionService.recordFinancialAudit({
      actor_id: params.actorId,
      actor_role: params.actorRole,
      action: 'RECONCILIATION_DISCREPANCY_RESOLVED',
      entity_type: 'reconciliation_discrepancies',
      entity_id: updated.id,
      previous_values: { status: existing.status },
      new_values: { status: updated.status, resolution_note: cleanNote },
      reason: cleanNote,
    });

    return { success: true, discrepancy: updated };
  }
}

export const marketplacePaymentService = new MarketplacePaymentService();
