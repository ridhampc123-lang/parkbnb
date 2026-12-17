import crypto from 'crypto';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { ensureValidUuid, repository } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import {
  CommissionHistoryEntry,
  FinancialAuditLogRecord,
  OwnerCommissionOverride,
  PlatformCommissionSettings,
} from '@/types/database';

import {
  DEFAULT_COMMISSION_PERCENTAGE,
  DEFAULT_MAX_COMMISSION_PERCENTAGE,
  MarketplaceSplitResult,
  inrToPaise,
  paiseToInr,
  calculateMarketplaceSplitPaise,
} from './commission-math';

export {
  DEFAULT_COMMISSION_PERCENTAGE,
  DEFAULT_MAX_COMMISSION_PERCENTAGE,
  inrToPaise,
  paiseToInr,
  calculateMarketplaceSplitPaise,
};
export type { MarketplaceSplitResult };

class InMemoryCommissionStore {
  settings: PlatformCommissionSettings = {
    id: '00000000-0000-4000-a000-000000000201',
    settings_key: 'default',
    default_commission_percentage: DEFAULT_COMMISSION_PERCENTAGE,
    max_commission_percentage: DEFAULT_MAX_COMMISSION_PERCENTAGE,
    require_owner_consent_on_increase: true,
    effective_from: '2026-01-01T00:00:00.000Z',
    updated_by: null,
    updated_at: new Date().toISOString(),
  };
  overrides = new Map<string, OwnerCommissionOverride>();
  history: CommissionHistoryEntry[] = [];
  financialAudits: FinancialAuditLogRecord[] = [];
}

const globalForCommission = globalThis as unknown as {
  __parkxoraCommissionStore?: InMemoryCommissionStore;
};

export function getCommissionMemStore(): InMemoryCommissionStore {
  if (!globalForCommission.__parkxoraCommissionStore) {
    globalForCommission.__parkxoraCommissionStore = new InMemoryCommissionStore();
  }
  return globalForCommission.__parkxoraCommissionStore;
}

class CommissionService {
  private isLivePostgres(): boolean {
    return getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test';
  }

  private getAdminClient() {
    if (!this.isLivePostgres()) return null;
    return getSupabaseServiceRoleClient();
  }

  async recordFinancialAudit(entry: Omit<FinancialAuditLogRecord, 'id' | 'created_at'>): Promise<FinancialAuditLogRecord> {
    const record: FinancialAuditLogRecord = {
      id: crypto.randomUUID(),
      ...entry,
      created_at: new Date().toISOString(),
    };
    getCommissionMemStore().financialAudits.unshift(record);

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        await supabase.from('financial_audit_logs').insert({
          id: record.id,
          actor_id: record.actor_id ? ensureValidUuid(record.actor_id) : null,
          actor_role: record.actor_role || null,
          action: record.action,
          entity_type: record.entity_type,
          entity_id: record.entity_id,
          previous_values: record.previous_values || null,
          new_values: record.new_values || null,
          reason: record.reason || null,
        });
      } catch (err: any) {
        console.warn('[CommissionService] recordFinancialAudit notice:', err?.message);
      }
    }
    return record;
  }

  async getFinancialAuditLogs(limit = 200): Promise<FinancialAuditLogRecord[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('financial_audit_logs')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(limit);
        if (!error && data) return data as FinancialAuditLogRecord[];
      } catch {}
    }
    return getCommissionMemStore().financialAudits.slice(0, limit);
  }

  async getPlatformSettings(): Promise<PlatformCommissionSettings> {
    const mem = getCommissionMemStore();
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('platform_commission_settings')
          .select('*')
          .eq('settings_key', 'default')
          .maybeSingle();
        if (!error && data) {
          const parsed: PlatformCommissionSettings = {
            ...(data as PlatformCommissionSettings),
            default_commission_percentage: Number(data.default_commission_percentage),
            max_commission_percentage: Number(data.max_commission_percentage),
          };
          mem.settings = parsed;
          return parsed;
        }
      } catch {}
    }

    // Keep synchronized with MarketplaceStore in local/in-memory mode when no commission history overrides it
    const storePct = Math.round((getLocalStore().getPlatformSettings().platformCommissionRate ?? 0.1) * 10000) / 100;
    if (!this.isLivePostgres() && mem.history.length === 0 && storePct >= 0 && storePct <= mem.settings.max_commission_percentage) {
      return {
        ...mem.settings,
        default_commission_percentage: storePct,
      };
    }

    return mem.settings;
  }

  async getOwnerOverride(ownerId: string): Promise<OwnerCommissionOverride | null> {
    const mem = getCommissionMemStore();
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('owner_commission_overrides')
          .select('*')
          .eq('owner_id', ensureValidUuid(ownerId))
          .maybeSingle();
        if (!error && data) {
          const parsed: OwnerCommissionOverride = {
            ...(data as OwnerCommissionOverride),
            commission_percentage: Number(data.commission_percentage),
            pending_commission_percentage:
              data.pending_commission_percentage !== null && data.pending_commission_percentage !== undefined
                ? Number(data.pending_commission_percentage)
                : null,
          };
          mem.overrides.set(ownerId, parsed);
          return parsed;
        }
      } catch {}
    }

    const memRow = mem.overrides.get(ownerId) || null;
    if (memRow) return memRow;

    // Compatibility with provider_profiles.commission_rate if set via legacy helpers in tests
    const prov = getLocalStore().getProviderProfile(ownerId);
    if (typeof prov?.commission_rate === 'number' && !isNaN(prov.commission_rate) && prov.commission_rate >= 0) {
      const pct = Math.round(prov.commission_rate * 10000) / 100;
      return {
        id: `legacy-${ownerId}`,
        owner_id: ownerId,
        commission_percentage: pct,
        pending_commission_percentage: null,
        is_active: true,
        consent_status: 'not_required',
        effective_from: prov.updated_at || new Date(0).toISOString(),
        reason: 'Configured host override',
        created_at: prov.created_at,
        updated_at: prov.updated_at,
      };
    }
    return null;
  }

  async getAllOwnerOverrides(): Promise<OwnerCommissionOverride[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('owner_commission_overrides')
          .select('*')
          .order('updated_at', { ascending: false });
        if (!error && data) {
          return data.map((row: any) => ({
            ...row,
            commission_percentage: Number(row.commission_percentage),
            pending_commission_percentage:
              row.pending_commission_percentage !== null && row.pending_commission_percentage !== undefined
                ? Number(row.pending_commission_percentage)
                : null,
          }));
        }
      } catch {}
    }
    return Array.from(getCommissionMemStore().overrides.values());
  }

  async getCommissionHistory(ownerId?: string, limit = 200): Promise<CommissionHistoryEntry[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        let query = supabase
          .from('commission_history')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(limit);
        if (ownerId) {
          query = query.eq('owner_id', ensureValidUuid(ownerId));
        }
        const { data, error } = await query;
        if (!error && data) {
          return data.map((row: any) => ({
            ...row,
            old_percentage: row.old_percentage !== null && row.old_percentage !== undefined ? Number(row.old_percentage) : null,
            new_percentage: Number(row.new_percentage),
          }));
        }
      } catch {}
    }
    return getCommissionMemStore()
      .history.filter((h) => !ownerId || h.owner_id === ownerId)
      .slice(0, limit);
  }

  private async appendHistory(entry: Omit<CommissionHistoryEntry, 'id' | 'created_at'>): Promise<CommissionHistoryEntry> {
    const record: CommissionHistoryEntry = {
      id: crypto.randomUUID(),
      ...entry,
      created_at: new Date().toISOString(),
    };
    getCommissionMemStore().history.unshift(record);

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        await supabase.from('commission_history').insert({
          id: record.id,
          old_percentage: record.old_percentage ?? null,
          new_percentage: record.new_percentage,
          scope: record.scope,
          owner_id: record.owner_id ? ensureValidUuid(record.owner_id) : null,
          reason: record.reason,
          effective_from: record.effective_from,
          changed_by: record.changed_by ? ensureValidUuid(record.changed_by) : null,
          changed_by_email: record.changed_by_email || null,
          metadata: record.metadata || {},
        });
      } catch (err: any) {
        console.warn('[CommissionService] appendHistory notice:', err?.message);
      }
    }
    return record;
  }

  /**
   * Resolves the effective commission rate for a future booking at `referenceTime`.
   * Priority: active, effective, consented owner override > effective global default (10%).
   */
  async resolveEffectiveCommissionForOwner(
    ownerId: string,
    referenceTime: Date = new Date()
  ): Promise<{
    commissionPercentage: number;
    source: 'owner_override' | 'global_default';
    effectiveFrom: string;
    maxCommissionPercentage: number;
    consentStatus?: string;
  }> {
    const [settings, override] = await Promise.all([
      this.getPlatformSettings(),
      this.getOwnerOverride(ownerId),
    ]);

    const refMs = referenceTime.getTime();
    if (
      override &&
      override.is_active &&
      ['not_required', 'accepted'].includes(override.consent_status) &&
      new Date(override.effective_from).getTime() <= refMs
    ) {
      return {
        commissionPercentage: override.commission_percentage,
        source: 'owner_override',
        effectiveFrom: override.effective_from,
        maxCommissionPercentage: settings.max_commission_percentage,
        consentStatus: override.consent_status,
      };
    }

    const globalEffectiveMs = new Date(settings.effective_from).getTime();
    const globalPct =
      globalEffectiveMs <= refMs ? settings.default_commission_percentage : DEFAULT_COMMISSION_PERCENTAGE;

    return {
      commissionPercentage: globalPct,
      source: 'global_default',
      effectiveFrom: settings.effective_from,
      maxCommissionPercentage: settings.max_commission_percentage,
    };
  }

  /**
   * Super-Admin only: updates the global default commission percentage.
   * Rejects negative, >100, or >max_commission_percentage values.
   */
  async updateGlobalCommissionRate(params: {
    actorId: string;
    actorRole: string;
    actorEmail: string;
    newPercentage: number;
    reason: string;
    effectiveFrom?: string;
    confirmed: boolean;
  }): Promise<{ success: boolean; settings?: PlatformCommissionSettings; error?: string }> {
    if (params.actorRole !== 'super_admin') {
      return { success: false, error: 'Forbidden: Only Super Admin can modify global platform commission.' };
    }
    if (!params.confirmed) {
      return { success: false, error: 'Explicit confirmation is required before modifying global commission.' };
    }
    const cleanReason = (params.reason || '').trim();
    if (cleanReason.length < 5) {
      return { success: false, error: 'A clear reason (minimum 5 characters) is mandatory for audit compliance.' };
    }

    const pct = Number(params.newPercentage);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      return { success: false, error: 'Commission percentage must be between 0% and 100%.' };
    }

    const current = await this.getPlatformSettings();
    if (pct > current.max_commission_percentage) {
      return {
        success: false,
        error: `Commission ${pct}% exceeds the configured business maximum policy (${current.max_commission_percentage}%).`,
      };
    }

    const roundedPct = Math.round(pct * 100) / 100;
    const effectiveIso = params.effectiveFrom ? new Date(params.effectiveFrom).toISOString() : new Date().toISOString();
    if (isNaN(new Date(effectiveIso).getTime())) {
      return { success: false, error: 'Invalid effective_from timestamp.' };
    }

    const oldPct = current.default_commission_percentage;
    const nowIso = new Date().toISOString();
    const updated: PlatformCommissionSettings = {
      ...current,
      default_commission_percentage: roundedPct,
      effective_from: effectiveIso,
      updated_by: params.actorId,
      updated_at: nowIso,
    };

    const mem = getCommissionMemStore();
    mem.settings = updated;
    getLocalStore().updatePlatformSettings(
      { platformCommissionRate: roundedPct / 100, gstRate: 0 },
      params.actorEmail
    );

    const supabase = this.getAdminClient();
    if (supabase) {
      await supabase
        .from('platform_commission_settings')
        .upsert(
          {
            id: updated.id,
            settings_key: 'default',
            default_commission_percentage: roundedPct,
            max_commission_percentage: updated.max_commission_percentage,
            require_owner_consent_on_increase: updated.require_owner_consent_on_increase,
            effective_from: effectiveIso,
            updated_by: ensureValidUuid(params.actorId),
            updated_at: nowIso,
          },
          { onConflict: 'settings_key' }
        );

      await supabase
        .from('platform_settings')
        .upsert({
          id: 'default',
          platform_commission_rate: roundedPct / 100,
          gst_rate: 0,
          updated_by: ensureValidUuid(params.actorId),
          updated_at: nowIso,
        });
    }

    await repository.saveActiveCommissionRule({
      commissionRate: roundedPct / 100,
      gstRate: 0,
      ruleName: `ParkXora Global Commission (${roundedPct}%)`,
    });

    await this.appendHistory({
      old_percentage: oldPct,
      new_percentage: roundedPct,
      scope: 'global_default',
      owner_id: null,
      reason: cleanReason,
      effective_from: effectiveIso,
      changed_by: params.actorId,
      changed_by_email: params.actorEmail,
    });

    await this.recordFinancialAudit({
      actor_id: params.actorId,
      actor_role: params.actorRole,
      action: 'GLOBAL_COMMISSION_UPDATED',
      entity_type: 'platform_commission_settings',
      entity_id: updated.id,
      previous_values: { default_commission_percentage: oldPct, effective_from: current.effective_from },
      new_values: { default_commission_percentage: roundedPct, effective_from: effectiveIso },
      reason: cleanReason,
    });

    await repository.recordAuditLog({
      operator_email: params.actorEmail,
      action: 'GLOBAL_COMMISSION_UPDATED',
      category: 'financial',
      target_id: updated.id,
      details: `Super Admin updated global commission from ${oldPct}% to ${roundedPct}% effective ${effectiveIso}. Reason: ${cleanReason}`,
    });

    return { success: true, settings: updated };
  }

  /**
   * Super-Admin only: updates the business maximum commission cap and/or consent policy.
   */
  async updateMaxCommissionPolicy(params: {
    actorId: string;
    actorRole: string;
    actorEmail: string;
    maxPercentage: number;
    requireOwnerConsentOnIncrease?: boolean;
    reason: string;
  }): Promise<{ success: boolean; settings?: PlatformCommissionSettings; error?: string }> {
    if (params.actorRole !== 'super_admin') {
      return { success: false, error: 'Forbidden: Only Super Admin can update the maximum commission policy.' };
    }
    const maxPct = Number(params.maxPercentage);
    if (!Number.isFinite(maxPct) || maxPct <= 0 || maxPct > 100) {
      return { success: false, error: 'Maximum commission policy must be between 0.01% and 100%.' };
    }
    const cleanReason = (params.reason || '').trim();
    if (cleanReason.length < 5) {
      return { success: false, error: 'Reason (min 5 characters) is mandatory.' };
    }

    const current = await this.getPlatformSettings();
    if (maxPct < current.default_commission_percentage) {
      return {
        success: false,
        error: `Maximum policy (${maxPct}%) cannot be lower than current default commission (${current.default_commission_percentage}%).`,
      };
    }

    const nowIso = new Date().toISOString();
    const updated: PlatformCommissionSettings = {
      ...current,
      max_commission_percentage: Math.round(maxPct * 100) / 100,
      require_owner_consent_on_increase:
        params.requireOwnerConsentOnIncrease ?? current.require_owner_consent_on_increase,
      updated_by: params.actorId,
      updated_at: nowIso,
    };

    getCommissionMemStore().settings = updated;
    const supabase = this.getAdminClient();
    if (supabase) {
      await supabase
        .from('platform_commission_settings')
        .update({
          max_commission_percentage: updated.max_commission_percentage,
          require_owner_consent_on_increase: updated.require_owner_consent_on_increase,
          updated_by: ensureValidUuid(params.actorId),
          updated_at: nowIso,
        })
        .eq('settings_key', 'default');
    }

    await this.appendHistory({
      old_percentage: current.max_commission_percentage,
      new_percentage: updated.max_commission_percentage,
      scope: 'max_policy',
      owner_id: null,
      reason: cleanReason,
      effective_from: nowIso,
      changed_by: params.actorId,
      changed_by_email: params.actorEmail,
    });

    await this.recordFinancialAudit({
      actor_id: params.actorId,
      actor_role: params.actorRole,
      action: 'MAX_COMMISSION_POLICY_UPDATED',
      entity_type: 'platform_commission_settings',
      entity_id: updated.id,
      previous_values: {
        max_commission_percentage: current.max_commission_percentage,
        require_owner_consent_on_increase: current.require_owner_consent_on_increase,
      },
      new_values: {
        max_commission_percentage: updated.max_commission_percentage,
        require_owner_consent_on_increase: updated.require_owner_consent_on_increase,
      },
      reason: cleanReason,
    });

    return { success: true, settings: updated };
  }

  /**
   * Authorized Finance/Admin sets an owner-specific commission override.
   * Rule 14: If the new rate is HIGHER than the owner's current effective rate and owner consent
   * is required, it is queued as pending_owner_consent and NOT activated until owner accepts.
   */
  async setOwnerCommissionOverride(params: {
    actorId: string;
    actorRole: string;
    actorEmail: string;
    ownerId: string;
    newPercentage: number;
    reason: string;
    effectiveFrom?: string;
    confirmed: boolean;
    requireOwnerConsent?: boolean;
  }): Promise<{
    success: boolean;
    override?: OwnerCommissionOverride;
    pendingConsent?: boolean;
    error?: string;
  }> {
    if (!['super_admin', 'admin', 'finance_manager'].includes(params.actorRole)) {
      return { success: false, error: 'Forbidden: Explicit finance/admin authorization required to modify owner commission.' };
    }
    if (!params.confirmed) {
      return { success: false, error: 'Explicit confirmation is required before saving an owner commission override.' };
    }
    const cleanReason = (params.reason || '').trim();
    if (cleanReason.length < 5) {
      return { success: false, error: 'A clear reason (minimum 5 characters) is mandatory.' };
    }

    const pct = Number(params.newPercentage);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      return { success: false, error: 'Commission percentage must be between 0% and 100%.' };
    }

    const settings = await this.getPlatformSettings();
    if (pct > settings.max_commission_percentage) {
      return {
        success: false,
        error: `Owner override ${pct}% exceeds maximum commission policy (${settings.max_commission_percentage}%).`,
      };
    }

    const roundedPct = Math.round(pct * 100) / 100;
    const effectiveIso = params.effectiveFrom ? new Date(params.effectiveFrom).toISOString() : new Date().toISOString();
    const existing = await this.getOwnerOverride(params.ownerId);
    const currentEffective = await this.resolveEffectiveCommissionForOwner(params.ownerId);
    const oldPct = currentEffective.commissionPercentage;
    const isIncrease = roundedPct > oldPct;
    const needsConsent =
      (params.requireOwnerConsent ?? settings.require_owner_consent_on_increase) && isIncrease;

    const nowIso = new Date().toISOString();
    const record: OwnerCommissionOverride = {
      id: existing && !existing.id.startsWith('legacy-') ? existing.id : crypto.randomUUID(),
      owner_id: params.ownerId,
      commission_percentage: needsConsent ? oldPct : roundedPct,
      pending_commission_percentage: needsConsent ? roundedPct : null,
      is_active: needsConsent ? Boolean(existing?.is_active) : true,
      consent_status: needsConsent ? 'pending_owner_consent' : 'not_required',
      consent_requested_at: needsConsent ? nowIso : existing?.consent_requested_at || null,
      consent_responded_at: needsConsent ? null : existing?.consent_responded_at || null,
      effective_from: needsConsent ? existing?.effective_from || nowIso : effectiveIso,
      reason: cleanReason,
      created_by: existing?.created_by || params.actorId,
      updated_by: params.actorId,
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
    };

    getCommissionMemStore().overrides.set(params.ownerId, record);

    if (!needsConsent) {
      const storeProv = getLocalStore().getProviderProfile(params.ownerId);
      if (storeProv) {
        getLocalStore().saveProviderProfile({
          ...storeProv,
          commission_rate: roundedPct / 100,
          updated_at: nowIso,
        });
      }
    }

    const supabase = this.getAdminClient();
    if (supabase) {
      await supabase.from('owner_commission_overrides').upsert(
        {
          id: record.id,
          owner_id: ensureValidUuid(params.ownerId),
          commission_percentage: record.commission_percentage,
          pending_commission_percentage: record.pending_commission_percentage,
          is_active: record.is_active,
          consent_status: record.consent_status,
          consent_requested_at: record.consent_requested_at,
          consent_responded_at: record.consent_responded_at,
          effective_from: record.effective_from,
          reason: record.reason,
          created_by: record.created_by ? ensureValidUuid(record.created_by) : null,
          updated_by: ensureValidUuid(params.actorId),
          updated_at: nowIso,
        },
        { onConflict: 'owner_id' }
      );

      if (!needsConsent) {
        await supabase
          .from('provider_profiles')
          .update({ commission_rate: roundedPct / 100, updated_at: nowIso })
          .eq('id', ensureValidUuid(params.ownerId));
      }
    }

    await this.appendHistory({
      old_percentage: oldPct,
      new_percentage: roundedPct,
      scope: needsConsent ? 'owner_consent_requested' : 'owner_override',
      owner_id: params.ownerId,
      reason: cleanReason,
      effective_from: effectiveIso,
      changed_by: params.actorId,
      changed_by_email: params.actorEmail,
      metadata: { pending_consent: needsConsent },
    });

    await this.recordFinancialAudit({
      actor_id: params.actorId,
      actor_role: params.actorRole,
      action: needsConsent ? 'OWNER_COMMISSION_INCREASE_PROPOSED' : 'OWNER_COMMISSION_OVERRIDE_SAVED',
      entity_type: 'owner_commission_overrides',
      entity_id: record.id,
      previous_values: { commission_percentage: oldPct, is_active: existing?.is_active ?? false },
      new_values: {
        commission_percentage: record.commission_percentage,
        pending_commission_percentage: record.pending_commission_percentage,
        is_active: record.is_active,
        consent_status: record.consent_status,
      },
      reason: cleanReason,
    });

    return { success: true, override: record, pendingConsent: needsConsent };
  }

  /**
   * Activates or deactivates an owner-specific commission override.
   */
  async toggleOwnerCommissionOverride(params: {
    actorId: string;
    actorRole: string;
    actorEmail: string;
    ownerId: string;
    isActive: boolean;
    reason: string;
  }): Promise<{ success: boolean; override?: OwnerCommissionOverride; error?: string }> {
    if (!['super_admin', 'admin', 'finance_manager'].includes(params.actorRole)) {
      return { success: false, error: 'Forbidden: Finance/Admin permission required.' };
    }
    const cleanReason = (params.reason || '').trim();
    if (cleanReason.length < 5) {
      return { success: false, error: 'A clear reason (min 5 characters) is required.' };
    }

    const existing = await this.getOwnerOverride(params.ownerId);
    if (!existing || existing.id.startsWith('legacy-')) {
      return { success: false, error: 'No owner-specific commission override exists for this owner.' };
    }

    const settings = await this.getPlatformSettings();
    if (
      params.isActive &&
      settings.require_owner_consent_on_increase &&
      existing.commission_percentage > settings.default_commission_percentage &&
      existing.consent_status !== 'accepted'
    ) {
      return {
        success: false,
        error: 'Cannot activate an override higher than global default without owner consent.',
      };
    }

    const nowIso = new Date().toISOString();
    const updated: OwnerCommissionOverride = {
      ...existing,
      is_active: params.isActive,
      updated_by: params.actorId,
      updated_at: nowIso,
    };

    getCommissionMemStore().overrides.set(params.ownerId, updated);
    const storeProv = getLocalStore().getProviderProfile(params.ownerId);
    if (storeProv) {
      getLocalStore().saveProviderProfile({
        ...storeProv,
        commission_rate: params.isActive ? updated.commission_percentage / 100 : null,
        updated_at: nowIso,
      });
    }

    const supabase = this.getAdminClient();
    if (supabase) {
      await supabase
        .from('owner_commission_overrides')
        .update({ is_active: params.isActive, updated_by: ensureValidUuid(params.actorId), updated_at: nowIso })
        .eq('owner_id', ensureValidUuid(params.ownerId));

      await supabase
        .from('provider_profiles')
        .update({
          commission_rate: params.isActive ? updated.commission_percentage / 100 : null,
          updated_at: nowIso,
        })
        .eq('id', ensureValidUuid(params.ownerId));
    }

    await this.appendHistory({
      old_percentage: existing.commission_percentage,
      new_percentage: params.isActive ? updated.commission_percentage : settings.default_commission_percentage,
      scope: params.isActive ? 'owner_override_activated' : 'owner_override_deactivated',
      owner_id: params.ownerId,
      reason: cleanReason,
      effective_from: nowIso,
      changed_by: params.actorId,
      changed_by_email: params.actorEmail,
    });

    await this.recordFinancialAudit({
      actor_id: params.actorId,
      actor_role: params.actorRole,
      action: params.isActive ? 'OWNER_COMMISSION_ACTIVATED' : 'OWNER_COMMISSION_DEACTIVATED',
      entity_type: 'owner_commission_overrides',
      entity_id: updated.id,
      previous_values: { is_active: existing.is_active },
      new_values: { is_active: params.isActive },
      reason: cleanReason,
    });

    return { success: true, override: updated };
  }

  /**
   * Owner accepts or declines a proposed commission increase before activation.
   */
  async respondToOwnerCommissionConsent(params: {
    ownerId: string;
    actorEmail: string;
    accept: boolean;
    note?: string;
  }): Promise<{ success: boolean; override?: OwnerCommissionOverride; error?: string }> {
    const existing = await this.getOwnerOverride(params.ownerId);
    if (!existing || existing.consent_status !== 'pending_owner_consent' || existing.pending_commission_percentage === null || existing.pending_commission_percentage === undefined) {
      return { success: false, error: 'No pending commission rate increase requires your consent.' };
    }

    const nowIso = new Date().toISOString();
    const proposedPct = existing.pending_commission_percentage;
    const oldPct = existing.commission_percentage;

    const updated: OwnerCommissionOverride = params.accept
      ? {
          ...existing,
          commission_percentage: proposedPct,
          pending_commission_percentage: null,
          is_active: true,
          consent_status: 'accepted',
          consent_responded_at: nowIso,
          effective_from: nowIso,
          updated_at: nowIso,
        }
      : {
          ...existing,
          pending_commission_percentage: null,
          consent_status: 'declined',
          consent_responded_at: nowIso,
          updated_at: nowIso,
        };

    getCommissionMemStore().overrides.set(params.ownerId, updated);
    if (params.accept) {
      const storeProv = getLocalStore().getProviderProfile(params.ownerId);
      if (storeProv) {
        getLocalStore().saveProviderProfile({
          ...storeProv,
          commission_rate: proposedPct / 100,
          updated_at: nowIso,
        });
      }
    }

    const supabase = this.getAdminClient();
    if (supabase) {
      await supabase
        .from('owner_commission_overrides')
        .update({
          commission_percentage: updated.commission_percentage,
          pending_commission_percentage: updated.pending_commission_percentage,
          is_active: updated.is_active,
          consent_status: updated.consent_status,
          consent_responded_at: updated.consent_responded_at,
          effective_from: updated.effective_from,
          updated_at: nowIso,
        })
        .eq('owner_id', ensureValidUuid(params.ownerId));

      if (params.accept) {
        await supabase
          .from('provider_profiles')
          .update({ commission_rate: proposedPct / 100, updated_at: nowIso })
          .eq('id', ensureValidUuid(params.ownerId));
      }
    }

    await this.appendHistory({
      old_percentage: oldPct,
      new_percentage: params.accept ? proposedPct : oldPct,
      scope: params.accept ? 'owner_consent_accepted' : 'owner_consent_declined',
      owner_id: params.ownerId,
      reason: params.note?.trim() || (params.accept ? 'Owner accepted updated commission terms' : 'Owner declined commission increase'),
      effective_from: nowIso,
      changed_by: params.ownerId,
      changed_by_email: params.actorEmail,
    });

    await this.recordFinancialAudit({
      actor_id: params.ownerId,
      actor_role: 'provider',
      action: params.accept ? 'OWNER_COMMISSION_CONSENT_ACCEPTED' : 'OWNER_COMMISSION_CONSENT_DECLINED',
      entity_type: 'owner_commission_overrides',
      entity_id: updated.id,
      previous_values: { commission_percentage: oldPct, pending_commission_percentage: proposedPct },
      new_values: {
        commission_percentage: updated.commission_percentage,
        consent_status: updated.consent_status,
      },
      reason: params.note?.trim() || 'Owner response to proposed commission rate',
    });

    return { success: true, override: updated };
  }

  /**
   * Computes revenue impact preview before saving a commission rate change.
   */
  previewCommissionImpact(params: {
    sampleBookingInr?: number;
    currentPercentage: number;
    proposedPercentage: number;
    monthlyGrossVolumeInr?: number;
  }) {
    const samplePaise = inrToPaise(params.sampleBookingInr ?? 500);
    const currentSample = calculateMarketplaceSplitPaise(samplePaise, params.currentPercentage);
    const proposedSample = calculateMarketplaceSplitPaise(samplePaise, params.proposedPercentage);
    const volumePaise = inrToPaise(params.monthlyGrossVolumeInr ?? 100000);
    const currentVol = calculateMarketplaceSplitPaise(volumePaise, params.currentPercentage);
    const proposedVol = calculateMarketplaceSplitPaise(volumePaise, params.proposedPercentage);

    return {
      sample: {
        bookingInr: paiseToInr(samplePaise),
        currentPlatformInr: currentSample.platformCommissionInr,
        currentOwnerInr: currentSample.ownerShareInr,
        proposedPlatformInr: proposedSample.platformCommissionInr,
        proposedOwnerInr: proposedSample.ownerShareInr,
        deltaPlatformInr: paiseToInr(proposedSample.platformCommissionPaise - currentSample.platformCommissionPaise),
      },
      volume: {
        grossVolumeInr: paiseToInr(volumePaise),
        currentPlatformInr: currentVol.platformCommissionInr,
        proposedPlatformInr: proposedVol.platformCommissionInr,
        deltaPlatformInr: paiseToInr(proposedVol.platformCommissionPaise - currentVol.platformCommissionPaise),
      },
    };
  }
}

export const commissionService = new CommissionService();
