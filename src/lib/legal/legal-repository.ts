import crypto from 'crypto';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { ensureValidUuid, repository } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { maskCustomerDisplayName } from '@/lib/privacy/customer-privacy';
import {
  AccountDeletionAdminNote,
  AccountDeletionObligationsSnapshot,
  AccountDeletionRequest,
  ContactCategory,
  ContactSubmission,
  DataRetentionRecord,
  DeletionRequestStatus,
  LegalAcceptance,
  LegalAcceptanceContext,
  LegalAcceptanceType,
  LegalAuditLog,
  LegalBusinessSettings,
  LegalDocument,
  LegalDocumentStatus,
  LegalDocumentType,
} from '@/types/database';
import {
  buildDefaultLegalDocuments,
  DEFAULT_LEGAL_BUSINESS_SETTINGS,
  LEGAL_PAGE_REGISTRY,
} from './default-documents';

class InMemoryLegalStore {
  businessSettings: LegalBusinessSettings = { ...DEFAULT_LEGAL_BUSINESS_SETTINGS };
  documents = new Map<string, LegalDocument>();
  acceptances: LegalAcceptance[] = [];
  deletionRequests = new Map<string, AccountDeletionRequest>();
  deletionAdminNotes: AccountDeletionAdminNote[] = [];
  retentionRecords: DataRetentionRecord[] = [];
  contactSubmissions: ContactSubmission[] = [];
  auditLogs: LegalAuditLog[] = [];

  constructor() {
    const defaults = buildDefaultLegalDocuments(this.businessSettings);
    for (const doc of Object.values(defaults)) {
      this.documents.set(doc.id, doc);
    }
  }
}

const globalForLegal = globalThis as unknown as {
  __parkbnbLegalStore?: InMemoryLegalStore;
};

export function getInMemoryLegalStore(): InMemoryLegalStore {
  if (!globalForLegal.__parkbnbLegalStore) {
    globalForLegal.__parkbnbLegalStore = new InMemoryLegalStore();
  }
  return globalForLegal.__parkbnbLegalStore;
}

class LegalRepository {
  private isLivePostgres(): boolean {
    return getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test';
  }

  private getAdminClient() {
    if (!this.isLivePostgres()) return null;
    return getSupabaseServiceRoleClient();
  }

  private isMissingTable(err: any): boolean {
    const code = err?.code || '';
    const msg = String(err?.message || '').toLowerCase();
    return (
      code === 'PGRST205' ||
      code === '42P01' ||
      msg.includes('schema cache') ||
      msg.includes('does not exist')
    );
  }

  // =========================================================================
  // 1. LEGAL & BUSINESS CONFIGURATION
  // =========================================================================
  private businessSettingsCache: { value: LegalBusinessSettings; expiresAt: number } | null = null;

  async getBusinessSettings(): Promise<LegalBusinessSettings> {
    if (
      process.env.NODE_ENV !== 'test' &&
      this.businessSettingsCache &&
      Date.now() < this.businessSettingsCache.expiresAt
    ) {
      return this.businessSettingsCache.value;
    }
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('legal_business_settings')
          .select('*')
          .eq('id', 'default')
          .maybeSingle();

        if (!error && data) {
          const val = data as LegalBusinessSettings;
          if (process.env.NODE_ENV !== 'test') {
            this.businessSettingsCache = { value: val, expiresAt: Date.now() + 60_000 };
          }
          return val;
        }
        if (error && !this.isMissingTable(error)) {
          console.warn('[LegalRepo] getBusinessSettings error:', error.message);
        }
      } catch (err: any) {
        console.warn('[LegalRepo] getBusinessSettings exception:', err?.message);
      }
    }
    return { ...getInMemoryLegalStore().businessSettings };
  }

  async updateBusinessSettings(params: {
    updates: Partial<Omit<LegalBusinessSettings, 'id' | 'created_at' | 'updated_at'>>;
    adminId: string;
    adminRole: string;
  }): Promise<{ success: boolean; settings?: LegalBusinessSettings; error?: string }> {
    const nowIso = new Date().toISOString();
    this.businessSettingsCache = null;
    const current = await this.getBusinessSettings();
    const next: LegalBusinessSettings = {
      ...current,
      brand_name: params.updates.brand_name?.trim() || current.brand_name || 'ParkBnB',
      legal_entity_name:
        params.updates.legal_entity_name !== undefined
          ? params.updates.legal_entity_name?.trim() || null
          : current.legal_entity_name,
      company_registration_cin:
        params.updates.company_registration_cin !== undefined
          ? params.updates.company_registration_cin?.trim().toUpperCase() || null
          : current.company_registration_cin,
      gstin:
        params.updates.gstin !== undefined
          ? params.updates.gstin?.trim().toUpperCase() || null
          : current.gstin,
      registered_address:
        params.updates.registered_address !== undefined
          ? params.updates.registered_address?.trim() || null
          : current.registered_address,
      support_email:
        params.updates.support_email !== undefined
          ? params.updates.support_email?.trim().toLowerCase() || null
          : current.support_email,
      support_phone:
        params.updates.support_phone !== undefined
          ? params.updates.support_phone?.trim() || null
          : current.support_phone,
      privacy_email:
        params.updates.privacy_email !== undefined
          ? params.updates.privacy_email?.trim().toLowerCase() || null
          : current.privacy_email,
      grievance_officer_name:
        params.updates.grievance_officer_name !== undefined
          ? params.updates.grievance_officer_name?.trim() || null
          : current.grievance_officer_name,
      grievance_officer_designation:
        params.updates.grievance_officer_designation !== undefined
          ? params.updates.grievance_officer_designation?.trim() || null
          : current.grievance_officer_designation,
      grievance_officer_email:
        params.updates.grievance_officer_email !== undefined
          ? params.updates.grievance_officer_email?.trim().toLowerCase() || null
          : current.grievance_officer_email,
      grievance_officer_phone:
        params.updates.grievance_officer_phone !== undefined
          ? params.updates.grievance_officer_phone?.trim() || null
          : current.grievance_officer_phone,
      grievance_officer_address:
        params.updates.grievance_officer_address !== undefined
          ? params.updates.grievance_officer_address?.trim() || null
          : current.grievance_officer_address,
      governing_jurisdiction:
        params.updates.governing_jurisdiction?.trim() || current.governing_jurisdiction,
      updated_by: ensureValidUuid(params.adminId),
      updated_at: nowIso,
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('legal_business_settings')
          .upsert({
            id: 'default',
            brand_name: next.brand_name,
            legal_entity_name: next.legal_entity_name,
            company_registration_cin: next.company_registration_cin,
            gstin: next.gstin,
            registered_address: next.registered_address,
            support_email: next.support_email,
            support_phone: next.support_phone,
            privacy_email: next.privacy_email,
            grievance_officer_name: next.grievance_officer_name,
            grievance_officer_designation: next.grievance_officer_designation,
            grievance_officer_email: next.grievance_officer_email,
            grievance_officer_phone: next.grievance_officer_phone,
            grievance_officer_address: next.grievance_officer_address,
            governing_jurisdiction: next.governing_jurisdiction,
            updated_by: next.updated_by,
            updated_at: nowIso,
          })
          .select()
          .single();

        if (!error && data) {
          getInMemoryLegalStore().businessSettings = data as LegalBusinessSettings;
          await this.recordLegalAuditLog({
            actorId: params.adminId,
            actorRole: params.adminRole,
            action: 'BUSINESS_SETTINGS_UPDATED',
            entityType: 'business_settings',
            entityId: 'default',
            details: 'Administrator updated legal entity and grievance contact configuration.',
          });
          return { success: true, settings: data as LegalBusinessSettings };
        }
        if (error && !this.isMissingTable(error)) {
          return { success: false, error: error.message };
        }
      } catch (err: any) {
        return { success: false, error: err?.message || 'Failed to update legal settings.' };
      }
    }

    getInMemoryLegalStore().businessSettings = next;
    await this.recordLegalAuditLog({
      actorId: params.adminId,
      actorRole: params.adminRole,
      action: 'BUSINESS_SETTINGS_UPDATED',
      entityType: 'business_settings',
      entityId: 'default',
      details: 'Administrator updated legal entity and grievance contact configuration.',
    });
    return { success: true, settings: next };
  }

  // =========================================================================
  // 2. POLICY VERSION MANAGEMENT (legal_documents)
  // =========================================================================
  async getPublishedDocument(documentType: LegalDocumentType): Promise<LegalDocument> {
    const settings = await this.getBusinessSettings();
    const defaults = buildDefaultLegalDocuments(settings);
    const supabase = this.getAdminClient();

    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('legal_documents')
          .select('*')
          .eq('document_type', documentType)
          .eq('status', 'published')
          .order('published_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (!error && data) {
          return data as LegalDocument;
        }
        if (error && !this.isMissingTable(error)) {
          console.warn('[LegalRepo] getPublishedDocument error:', error.message);
        }
      } catch (err: any) {
        console.warn('[LegalRepo] getPublishedDocument exception:', err?.message);
      }
    }

    const mem = getInMemoryLegalStore();
    const memDoc = Array.from(mem.documents.values()).find(
      (d) => d.document_type === documentType && d.status === 'published'
    );
    return memDoc || defaults[documentType];
  }

  async getAllPublishedDocuments(): Promise<Record<LegalDocumentType, LegalDocument>> {
    const settings = await this.getBusinessSettings();
    const defaults = buildDefaultLegalDocuments(settings);
    const result: Record<LegalDocumentType, LegalDocument> = { ...defaults };

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('legal_documents')
          .select('*')
          .eq('status', 'published');

        if (!error && data && data.length > 0) {
          for (const row of data as LegalDocument[]) {
            result[row.document_type] = row;
          }
          return result;
        }
      } catch {
        // Fallback cleanly
      }
    }

    const mem = getInMemoryLegalStore();
    for (const doc of mem.documents.values()) {
      if (doc.status === 'published') {
        result[doc.document_type] = doc;
      }
    }
    return result;
  }

  async listAllDocuments(documentType?: LegalDocumentType): Promise<LegalDocument[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        let query = supabase
          .from('legal_documents')
          .select('*')
          .order('created_at', { ascending: false });
        if (documentType) {
          query = query.eq('document_type', documentType);
        }
        const { data, error } = await query;
        if (!error && data) {
          if (data.length === 0 && !documentType) {
            // Return seeded defaults alongside DB empty state if migration didn't seed rows yet
            return Object.values(buildDefaultLegalDocuments(await this.getBusinessSettings()));
          }
          return data as LegalDocument[];
        }
      } catch {
        // Fallback below
      }
    }

    const all = Array.from(getInMemoryLegalStore().documents.values());
    const filtered = documentType ? all.filter((d) => d.document_type === documentType) : all;
    return filtered.sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
  }

  async createDocumentDraft(params: {
    documentType: LegalDocumentType;
    title: string;
    version: string;
    summary?: string;
    content: string;
    requiresReconsent?: boolean;
    effectiveAt?: string | null;
    adminId: string;
    adminRole: string;
  }): Promise<{ success: boolean; document?: LegalDocument; error?: string }> {
    const cleanVersion = params.version.trim();
    const cleanTitle = params.title.trim();
    const cleanContent = params.content.trim();
    if (!cleanVersion || !cleanTitle || cleanContent.length < 30) {
      return {
        success: false,
        error: 'Document title, version, and full content (minimum 30 characters) are required.',
      };
    }

    const meta = LEGAL_PAGE_REGISTRY[params.documentType];
    if (!meta) {
      return { success: false, error: 'Unsupported legal document type.' };
    }

    const nowIso = new Date().toISOString();
    this.businessSettingsCache = null;
    const doc: LegalDocument = {
      id: crypto.randomUUID(),
      document_type: params.documentType,
      title: cleanTitle,
      slug: meta.slug,
      version: cleanVersion,
      summary: params.summary?.trim() || null,
      content: cleanContent,
      status: 'draft',
      requires_reconsent: Boolean(params.requiresReconsent),
      effective_at: params.effectiveAt || null,
      published_at: null,
      created_by: ensureValidUuid(params.adminId),
      updated_by: ensureValidUuid(params.adminId),
      created_at: nowIso,
      updated_at: nowIso,
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('legal_documents')
          .insert({
            id: doc.id,
            document_type: doc.document_type,
            title: doc.title,
            slug: doc.slug,
            version: doc.version,
            summary: doc.summary,
            content: doc.content,
            status: 'draft',
            requires_reconsent: doc.requires_reconsent,
            effective_at: doc.effective_at,
            created_by: doc.created_by,
            updated_by: doc.updated_by,
          })
          .select()
          .single();

        if (!error && data) {
          getInMemoryLegalStore().documents.set(doc.id, data as LegalDocument);
          await this.recordLegalAuditLog({
            actorId: params.adminId,
            actorRole: params.adminRole,
            action: 'LEGAL_DOCUMENT_DRAFT_CREATED',
            entityType: 'legal_document',
            entityId: doc.id,
            details: `Created draft ${doc.document_type} version ${doc.version}.`,
          });
          return { success: true, document: data as LegalDocument };
        }
        if (error && !this.isMissingTable(error)) {
          return { success: false, error: error.message };
        }
      } catch (err: any) {
        return { success: false, error: err?.message || 'Failed to create legal document draft.' };
      }
    }

    const mem = getInMemoryLegalStore();
    for (const existing of mem.documents.values()) {
      if (existing.document_type === doc.document_type && existing.version === doc.version) {
        return {
          success: false,
          error: `Version ${doc.version} already exists for ${doc.document_type}.`,
        };
      }
    }
    mem.documents.set(doc.id, doc);
    await this.recordLegalAuditLog({
      actorId: params.adminId,
      actorRole: params.adminRole,
      action: 'LEGAL_DOCUMENT_DRAFT_CREATED',
      entityType: 'legal_document',
      entityId: doc.id,
      details: `Created draft ${doc.document_type} version ${doc.version}.`,
    });
    return { success: true, document: doc };
  }

  async publishDocumentVersion(params: {
    documentId: string;
    adminId: string;
    adminRole: string;
  }): Promise<{ success: boolean; document?: LegalDocument; error?: string }> {
    const nowIso = new Date().toISOString();
    this.businessSettingsCache = null;
    const supabase = this.getAdminClient();

    if (supabase) {
      try {
        const { data: target, error: findErr } = await supabase
          .from('legal_documents')
          .select('*')
          .eq('id', params.documentId)
          .maybeSingle();

        if (!findErr && target) {
          const doc = target as LegalDocument;
          if (doc.status === 'archived') {
            return {
              success: false,
              error: 'Archived legal versions cannot be directly re-published. Create a new revision.',
            };
          }

          await supabase
            .from('legal_documents')
            .update({
              status: 'archived',
              updated_by: ensureValidUuid(params.adminId),
              updated_at: nowIso,
            })
            .eq('document_type', doc.document_type)
            .eq('status', 'published')
            .neq('id', doc.id);

          const { data: updated, error: pubErr } = await supabase
            .from('legal_documents')
            .update({
              status: 'published',
              published_at: nowIso,
              effective_at: doc.effective_at || nowIso,
              updated_by: ensureValidUuid(params.adminId),
              updated_at: nowIso,
            })
            .eq('id', doc.id)
            .select()
            .single();

          if (pubErr) {
            return { success: false, error: pubErr.message };
          }

          getInMemoryLegalStore().documents.set(doc.id, updated as LegalDocument);
          await this.recordLegalAuditLog({
            actorId: params.adminId,
            actorRole: params.adminRole,
            action: 'LEGAL_DOCUMENT_PUBLISHED',
            entityType: 'legal_document',
            entityId: doc.id,
            details: `Published ${doc.document_type} version ${doc.version}. Previous active version archived.`,
          });
          return { success: true, document: updated as LegalDocument };
        }
      } catch (err: any) {
        return { success: false, error: err?.message || 'Failed to publish legal document.' };
      }
    }

    const mem = getInMemoryLegalStore();
    const doc = mem.documents.get(params.documentId);
    if (!doc) {
      return { success: false, error: 'Legal document version not found.' };
    }
    if (doc.status === 'archived') {
      return {
        success: false,
        error: 'Archived versions cannot be re-published. Create a new version instead.',
      };
    }

    for (const [id, existing] of mem.documents.entries()) {
      if (
        existing.document_type === doc.document_type &&
        existing.status === 'published' &&
        id !== doc.id
      ) {
        mem.documents.set(id, { ...existing, status: 'archived', updated_at: nowIso });
      }
    }

    const published: LegalDocument = {
      ...doc,
      status: 'published',
      published_at: nowIso,
      effective_at: doc.effective_at || nowIso,
      updated_by: params.adminId,
      updated_at: nowIso,
    };
    mem.documents.set(published.id, published);

    await this.recordLegalAuditLog({
      actorId: params.adminId,
      actorRole: params.adminRole,
      action: 'LEGAL_DOCUMENT_PUBLISHED',
      entityType: 'legal_document',
      entityId: published.id,
      details: `Published ${published.document_type} version ${published.version}.`,
    });

    return { success: true, document: published };
  }

  async updateDraftDocument(params: {
    documentId: string;
    title: string;
    summary?: string;
    content: string;
    requiresReconsent?: boolean;
    adminId: string;
    adminRole: string;
  }): Promise<{ success: boolean; document?: LegalDocument; error?: string }> {
    const nowIso = new Date().toISOString();
    this.businessSettingsCache = null;
    const supabase = this.getAdminClient();

    if (supabase) {
      try {
        const { data: existing } = await supabase
          .from('legal_documents')
          .select('*')
          .eq('id', params.documentId)
          .maybeSingle();

        if (existing) {
          if ((existing as LegalDocument).status !== 'draft') {
            return {
              success: false,
              error: 'Published or archived legal versions are immutable. Create a new draft version.',
            };
          }

          const { data: updated, error } = await supabase
            .from('legal_documents')
            .update({
              title: params.title.trim(),
              summary: params.summary?.trim() || null,
              content: params.content.trim(),
              requires_reconsent: Boolean(params.requiresReconsent),
              updated_by: ensureValidUuid(params.adminId),
              updated_at: nowIso,
            })
            .eq('id', params.documentId)
            .select()
            .single();

          if (error) return { success: false, error: error.message };
          getInMemoryLegalStore().documents.set(params.documentId, updated as LegalDocument);
          return { success: true, document: updated as LegalDocument };
        }
      } catch (err: any) {
        return { success: false, error: err?.message || 'Failed to update draft.' };
      }
    }

    const mem = getInMemoryLegalStore();
    const doc = mem.documents.get(params.documentId);
    if (!doc) return { success: false, error: 'Document not found.' };
    if (doc.status !== 'draft') {
      return {
        success: false,
        error: 'Published or archived legal versions are immutable. Create a new draft version.',
      };
    }

    const updated: LegalDocument = {
      ...doc,
      title: params.title.trim(),
      summary: params.summary?.trim() || null,
      content: params.content.trim(),
      requires_reconsent: Boolean(params.requiresReconsent),
      updated_by: params.adminId,
      updated_at: nowIso,
    };
    mem.documents.set(updated.id, updated);
    return { success: true, document: updated };
  }

  // =========================================================================
  // 3. POLICY ACCEPTANCE & CONSENT RECORDING (legal_acceptances)
  // =========================================================================
  async recordLegalAcceptance(params: {
    userId: string;
    userPublicRef?: string | null;
    documentId?: string | null;
    documentType: LegalAcceptanceType;
    documentVersion: string;
    accepted: boolean;
    acceptanceContext: LegalAcceptanceContext;
    relatedBookingId?: string | null;
    marketingConsent?: boolean;
    ipAddress?: string | null;
    userAgent?: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<{ success: boolean; acceptance?: LegalAcceptance; error?: string }> {
    if (!params.accepted) {
      return {
        success: false,
        error: 'Explicit user consent (accepted = true) is required to record policy acceptance.',
      };
    }

    const nowIso = new Date().toISOString();
    this.businessSettingsCache = null;
    const validUserId = ensureValidUuid(params.userId);
    const validBookingId = params.relatedBookingId ? ensureValidUuid(params.relatedBookingId) : null;

    // Resolve documentId if it exists in DB to avoid FK violations with synthetic IDs
    let validDocumentId: string | null = params.documentId || null;
    const supabase = this.getAdminClient();
    if (supabase && validDocumentId) {
      try {
        const { data: docExists } = await supabase
          .from('legal_documents')
          .select('id')
          .eq('id', validDocumentId)
          .maybeSingle();
        if (!docExists) {
          validDocumentId = null;
        }
      } catch {
        validDocumentId = null;
      }
    }

    const record: LegalAcceptance = {
      id: crypto.randomUUID(),
      user_id: validUserId,
      user_public_ref: params.userPublicRef || null,
      document_id: validDocumentId,
      document_type: params.documentType,
      document_version: params.documentVersion,
      accepted: true,
      accepted_at: nowIso,
      acceptance_context: params.acceptanceContext,
      related_booking_id: validBookingId,
      marketing_consent: Boolean(params.marketingConsent),
      ip_address: params.ipAddress || null,
      user_agent: params.userAgent || null,
      metadata: params.metadata || {},
      created_at: nowIso,
    };

    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('legal_acceptances')
          .insert({
            id: record.id,
            user_id: record.user_id,
            user_public_ref: record.user_public_ref,
            document_id: record.document_id,
            document_type: record.document_type,
            document_version: record.document_version,
            accepted: true,
            accepted_at: record.accepted_at,
            acceptance_context: record.acceptance_context,
            related_booking_id: record.related_booking_id,
            marketing_consent: record.marketing_consent,
            ip_address: record.ip_address,
            user_agent: record.user_agent,
            metadata: record.metadata,
          })
          .select()
          .single();

        if (!error && data) {
          getInMemoryLegalStore().acceptances.unshift(data as LegalAcceptance);
          return { success: true, acceptance: data as LegalAcceptance };
        }
        if (error && !this.isMissingTable(error)) {
          return { success: false, error: error.message };
        }
      } catch (err: any) {
        console.warn('[LegalRepo] recordLegalAcceptance notice:', err?.message);
      }
    }

    getInMemoryLegalStore().acceptances.unshift(record);
    return { success: true, acceptance: record };
  }

  async recordBulkLegalAcceptances(
    items: Array<Parameters<LegalRepository['recordLegalAcceptance']>[0]>
  ): Promise<{ success: boolean; acceptances: LegalAcceptance[]; error?: string }> {
    const saved: LegalAcceptance[] = [];
    for (const item of items) {
      const res = await this.recordLegalAcceptance(item);
      if (!res.success || !res.acceptance) {
        return { success: false, acceptances: saved, error: res.error };
      }
      saved.push(res.acceptance);
    }
    return { success: true, acceptances: saved };
  }

  async getUserLegalAcceptances(userId: string): Promise<LegalAcceptance[]> {
    const validUserId = ensureValidUuid(userId);
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('legal_acceptances')
          .select('*')
          .eq('user_id', validUserId)
          .order('accepted_at', { ascending: false });

        if (!error && data) {
          return data as LegalAcceptance[];
        }
      } catch {
        // Fallback
      }
    }

    return getInMemoryLegalStore().acceptances.filter(
      (a) => a.user_id === userId || a.user_id === validUserId
    );
  }

  async listLegalAcceptancesForAdmin(filters?: {
    documentType?: LegalAcceptanceType | 'all';
    context?: LegalAcceptanceContext | 'all';
    search?: string;
    limit?: number;
  }): Promise<LegalAcceptance[]> {
    const limit = filters?.limit || 200;
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        let query = supabase
          .from('legal_acceptances')
          .select('*')
          .order('accepted_at', { ascending: false })
          .limit(limit);

        if (filters?.documentType && filters.documentType !== 'all') {
          query = query.eq('document_type', filters.documentType);
        }
        if (filters?.context && filters.context !== 'all') {
          query = query.eq('acceptance_context', filters.context);
        }
        const { data, error } = await query;
        if (!error && data) {
          let rows = data as LegalAcceptance[];
          if (filters?.search?.trim()) {
            const q = filters.search.trim().toLowerCase();
            rows = rows.filter(
              (r) =>
                (r.user_id || '').toLowerCase().includes(q) ||
                (r.user_public_ref || '').toLowerCase().includes(q) ||
                r.document_version.toLowerCase().includes(q) ||
                (r.related_booking_id || '').toLowerCase().includes(q)
            );
          }
          return rows;
        }
      } catch {
        // Fallback
      }
    }

    let rows = [...getInMemoryLegalStore().acceptances];
    if (filters?.documentType && filters.documentType !== 'all') {
      rows = rows.filter((r) => r.document_type === filters.documentType);
    }
    if (filters?.context && filters.context !== 'all') {
      rows = rows.filter((r) => r.acceptance_context === filters.context);
    }
    if (filters?.search?.trim()) {
      const q = filters.search.trim().toLowerCase();
      rows = rows.filter(
        (r) =>
          (r.user_id || '').toLowerCase().includes(q) ||
          (r.user_public_ref || '').toLowerCase().includes(q) ||
          r.document_version.toLowerCase().includes(q) ||
          (r.related_booking_id || '').toLowerCase().includes(q)
      );
    }
    return rows.slice(0, limit);
  }

  async getReconsentRequiredDocuments(userId: string): Promise<LegalDocument[]> {
    const [publishedDocs, userAcceptances] = await Promise.all([
      this.getAllPublishedDocuments(),
      this.getUserLegalAcceptances(userId),
    ]);

    const acceptedKeys = new Set(
      userAcceptances.map((a) => `${a.document_type}:${a.document_version}`)
    );

    const requiredTypes: LegalDocumentType[] = ['privacy_policy', 'terms_and_conditions'];
    return requiredTypes
      .map((t) => publishedDocs[t])
      .filter(
        (doc) =>
          doc &&
          doc.requires_reconsent &&
          !acceptedKeys.has(`${doc.document_type}:${doc.version}`)
      );
  }

  // =========================================================================
  // 4. CONTACT US & GRIEVANCE SUBMISSIONS
  // =========================================================================
  async createContactSubmission(params: {
    userId?: string | null;
    name: string;
    email: string;
    phone?: string | null;
    category: ContactCategory;
    bookingReference?: string | null;
    subject: string;
    message: string;
    ipAddress?: string | null;
    honeypot?: string | null;
  }): Promise<{ success: boolean; submission?: ContactSubmission; error?: string }> {
    if (params.honeypot && params.honeypot.trim().length > 0) {
      return { success: false, error: 'Invalid form submission.' };
    }

    const name = params.name.trim();
    const email = params.email.trim().toLowerCase();
    const subject = params.subject.trim();
    const message = params.message.trim();
    const phone = params.phone?.replace(/\s+/g, '').trim() || null;

    if (name.length < 2 || name.length > 120) {
      return { success: false, error: 'Please enter your full name (2–120 characters).' };
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { success: false, error: 'Please enter a valid email address.' };
    }
    if (subject.length < 4 || subject.length > 160) {
      return { success: false, error: 'Please enter a subject (4–160 characters).' };
    }
    if (message.length < 15 || message.length > 3000) {
      return { success: false, error: 'Please describe your enquiry in 15–3000 characters.' };
    }

    const ipHash = params.ipAddress
      ? crypto.createHash('sha256').update(params.ipAddress).digest('hex').slice(0, 24)
      : null;

    const fifteenMinsAgoIso = new Date(Date.now() - 15 * 60_000).toISOString();
    const supabase = this.getAdminClient();

    // Rate limiting check (max 5 submissions per 15 minutes per IP hash or email)
    if (supabase) {
      try {
        if (ipHash) {
          const { count } = await supabase
            .from('contact_submissions')
            .select('id', { count: 'exact', head: true })
            .eq('ip_hash', ipHash)
            .gte('created_at', fifteenMinsAgoIso);
          if ((count || 0) >= 5) {
            return {
              success: false,
              error: 'Too many submissions received recently. Please wait 15 minutes before submitting again.',
            };
          }
        }
        const { count: emailCount } = await supabase
          .from('contact_submissions')
          .select('id', { count: 'exact', head: true })
          .eq('email', email)
          .gte('created_at', fifteenMinsAgoIso);
        if ((emailCount || 0) >= 5) {
          return {
            success: false,
            error: 'Too many submissions from this email recently. Please wait 15 minutes.',
          };
        }
      } catch {
        // Continue to in-memory check
      }
    } else {
      const memRecent = getInMemoryLegalStore().contactSubmissions.filter(
        (s) =>
          s.created_at >= fifteenMinsAgoIso &&
          ((ipHash && s.ip_hash === ipHash) || s.email === email)
      );
      if (memRecent.length >= 5) {
        return {
          success: false,
          error: 'Too many submissions received recently. Please wait 15 minutes.',
        };
      }
    }

    const nowIso = new Date().toISOString();
    this.businessSettingsCache = null;
    const datePart = nowIso.slice(0, 10).replace(/-/g, '');
    const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
    const submission: ContactSubmission = {
      id: crypto.randomUUID(),
      reference_number: `CNT-${datePart}-${suffix}`,
      user_id: params.userId ? ensureValidUuid(params.userId) : null,
      name,
      email,
      phone,
      category: params.category,
      booking_reference: params.bookingReference?.trim() || null,
      subject,
      message,
      status: 'new',
      ip_hash: ipHash,
      created_at: nowIso,
      updated_at: nowIso,
    };

    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('contact_submissions')
          .insert({
            id: submission.id,
            reference_number: submission.reference_number,
            user_id: submission.user_id,
            name: submission.name,
            email: submission.email,
            phone: submission.phone,
            category: submission.category,
            booking_reference: submission.booking_reference,
            subject: submission.subject,
            message: submission.message,
            status: submission.status,
            ip_hash: submission.ip_hash,
          })
          .select()
          .single();

        if (!error && data) {
          getInMemoryLegalStore().contactSubmissions.unshift(data as ContactSubmission);
          await this.recordLegalAuditLog({
            actorId: params.userId || null,
            actorRole: params.userId ? 'authenticated_user' : 'visitor',
            action: 'CONTACT_SUBMISSION_CREATED',
            entityType: 'contact_submission',
            entityId: submission.id,
            details: `Submitted ${submission.category} enquiry (${submission.reference_number}).`,
          });
          return { success: true, submission: data as ContactSubmission };
        }
        if (error && !this.isMissingTable(error)) {
          return { success: false, error: error.message };
        }
      } catch (err: any) {
        return { success: false, error: err?.message || 'Unable to submit inquiry.' };
      }
    }

    getInMemoryLegalStore().contactSubmissions.unshift(submission);
    await this.recordLegalAuditLog({
      actorId: params.userId || null,
      actorRole: params.userId ? 'authenticated_user' : 'visitor',
      action: 'CONTACT_SUBMISSION_CREATED',
      entityType: 'contact_submission',
      entityId: submission.id,
      details: `Submitted ${submission.category} enquiry (${submission.reference_number}).`,
    });
    return { success: true, submission };
  }

  async listContactSubmissionsForAdmin(filters?: {
    category?: ContactCategory | 'all';
    status?: ContactSubmission['status'] | 'all';
  }): Promise<ContactSubmission[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        let query = supabase
          .from('contact_submissions')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(200);
        if (filters?.category && filters.category !== 'all') {
          query = query.eq('category', filters.category);
        }
        if (filters?.status && filters.status !== 'all') {
          query = query.eq('status', filters.status);
        }
        const { data, error } = await query;
        if (!error && data) return data as ContactSubmission[];
      } catch {
        // Fallback
      }
    }

    let rows = [...getInMemoryLegalStore().contactSubmissions];
    if (filters?.category && filters.category !== 'all') {
      rows = rows.filter((r) => r.category === filters.category);
    }
    if (filters?.status && filters.status !== 'all') {
      rows = rows.filter((r) => r.status === filters.status);
    }
    return rows;
  }

  async updateContactSubmissionStatus(params: {
    submissionId: string;
    status: ContactSubmission['status'];
    adminId: string;
    adminRole: string;
  }): Promise<{ success: boolean; error?: string }> {
    const nowIso = new Date().toISOString();
    this.businessSettingsCache = null;
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { error } = await supabase
          .from('contact_submissions')
          .update({ status: params.status, updated_at: nowIso })
          .eq('id', params.submissionId);
        if (error && !this.isMissingTable(error)) {
          return { success: false, error: error.message };
        }
      } catch (err: any) {
        return { success: false, error: err?.message || 'Update failed.' };
      }
    }

    const mem = getInMemoryLegalStore();
    const idx = mem.contactSubmissions.findIndex((s) => s.id === params.submissionId);
    if (idx >= 0) {
      mem.contactSubmissions[idx] = {
        ...mem.contactSubmissions[idx],
        status: params.status,
        updated_at: nowIso,
      };
    }

    await this.recordLegalAuditLog({
      actorId: params.adminId,
      actorRole: params.adminRole,
      action: 'CONTACT_SUBMISSION_STATUS_UPDATED',
      entityType: 'contact_submission',
      entityId: params.submissionId,
      details: `Contact submission marked as ${params.status}.`,
    });
    return { success: true };
  }

  // =========================================================================
  // 5. ACCOUNT DELETION OBLIGATIONS & REQUESTS
  // =========================================================================
  async evaluateUserDeletionObligations(
    userId: string
  ): Promise<AccountDeletionObligationsSnapshot> {
    const validUserId = ensureValidUuid(userId);
    const profile = await repository.getProfileById(userId);
    const userRole = profile?.role || 'customer';

    const [customerBookings, providerBookings, spaces, tickets, cancelRequests, refunds] =
      await Promise.all([
        repository.getBookingsByCustomer(userId),
        userRole === 'provider' ? repository.getBookingsByProvider(userId) : Promise.resolve([]),
        userRole === 'provider' ? repository.getSpacesByProvider(userId) : Promise.resolve([]),
        repository.getAllTickets(),
        cancellationRepo.getCancellationRequests({}),
        cancellationRepo.getRefunds({}),
      ]);

    const allUserBookingsMap = new Map<string, (typeof customerBookings)[number]>();
    for (const b of [...customerBookings, ...providerBookings]) {
      allUserBookingsMap.set(b.id, b);
    }
    const allUserBookings = Array.from(allUserBookingsMap.values());
    const nowMs = Date.now();

    const activeBookings = allUserBookings.filter((b) => {
      if (['hold_pending', 'confirmed', 'active', 'disputed'].includes(b.status)) {
        return true;
      }
      if (
        b.booking_state &&
        ['pending_payment', 'confirmed', 'cancellation_requested', 'cancellation_under_review', 'overdue'].includes(
          b.booking_state
        )
      ) {
        return true;
      }
      return false;
    });

    const upcomingBookings = activeBookings.filter(
      (b) => new Date(b.start_time).getTime() > nowMs
    );

    const overdueBookings = allUserBookings.filter(
      (b) =>
        b.checkout_status === 'OVERDUE_UNCONFIRMED' ||
        b.checkout_status === 'OVERSTAY_CONFIRMED' ||
        b.booking_state === 'overdue'
    );

    const userBookingIds = new Set(allUserBookings.map((b) => b.id));
    const unresolvedCancellations = cancelRequests.filter(
      (r) =>
        (r.requested_by === userId ||
          r.requested_by === validUserId ||
          userBookingIds.has(r.booking_id)) &&
        ['submitted', 'under_review'].includes(r.status)
    );

    const unresolvedRefunds = refunds.filter(
      (rf) =>
        userBookingIds.has(rf.booking_id) &&
        ['pending', 'approved', 'processing', 'retry_pending', 'manual_review'].includes(rf.status)
    );

    const openDisputes = tickets.filter(
      (t) =>
        (t.user_id === userId || t.user_id === validUserId || (t.booking_id && userBookingIds.has(t.booking_id))) &&
        ['open', 'in_progress'].includes(t.status)
    );

    const activeListings = spaces.filter(
      (s) => s.is_active && s.status !== 'rejected' && s.status !== 'suspended'
    );

    let outstandingOwnerPayoutInr = 0;
    if (userRole === 'provider') {
      const supabase = this.getAdminClient();
      if (supabase) {
        try {
          const accountTag = `PROVIDER_ESCROW:${validUserId}`;
          const { data: ledgerRows } = await supabase
            .from('financial_ledger_entries')
            .select('debit_account, credit_account, amount')
            .or(`credit_account.eq.${accountTag},debit_account.eq.${accountTag}`);
          if (ledgerRows) {
            const credits = ledgerRows
              .filter((r: any) => r.credit_account === accountTag)
              .reduce((s: number, r: any) => s + Number(r.amount || 0), 0);
            const debits = ledgerRows
              .filter((r: any) => r.debit_account === accountTag)
              .reduce((s: number, r: any) => s + Number(r.amount || 0), 0);
            outstandingOwnerPayoutInr = Math.max(0, Math.round((credits - debits) * 100) / 100);
          }
        } catch {
          outstandingOwnerPayoutInr = 0;
        }
      } else {
        const accountTag = `PROVIDER_ESCROW:${userId}`;
        const accountTagValid = `PROVIDER_ESCROW:${validUserId}`;
        const entries = getLocalStore().getLedgerEntries();
        const credits = entries
          .filter((e) => e.credit_account === accountTag || e.credit_account === accountTagValid)
          .reduce((s, e) => s + Number(e.amount || 0), 0);
        const debits = entries
          .filter((e) => e.debit_account === accountTag || e.debit_account === accountTagValid)
          .reduce((s, e) => s + Number(e.amount || 0), 0);
        outstandingOwnerPayoutInr = Math.max(0, Math.round((credits - debits) * 100) / 100);
      }
    }

    const blockingReasons: string[] = [];
    if (activeBookings.length > 0) {
      blockingReasons.push(
        `${activeBookings.length} active or pending booking(s) must complete or be resolved first.`
      );
    }
    if (overdueBookings.length > 0) {
      blockingReasons.push(
        `${overdueBookings.length} overdue checkout/overstay settlement(s) require closure.`
      );
    }
    if (unresolvedCancellations.length > 0 || unresolvedRefunds.length > 0) {
      blockingReasons.push(
        `${unresolvedCancellations.length + unresolvedRefunds.length} unresolved cancellation/refund workflow(s) are still open.`
      );
    }
    if (openDisputes.length > 0) {
      blockingReasons.push(
        `${openDisputes.length} open support/dispute ticket(s) must be closed or resolved.`
      );
    }
    if (userRole === 'provider' && outstandingOwnerPayoutInr > 0.01) {
      blockingReasons.push(
        `Outstanding owner escrow payout balance of ₹${outstandingOwnerPayoutInr.toFixed(2)} must be settled before final deletion.`
      );
    }

    const historicalPaymentsCount = allUserBookings.filter(
      (b) =>
        (b.captured_amount || 0) > 0 ||
        ['captured', 'refunded', 'partially_refunded'].includes(b.payment_status || '') ||
        ['confirmed', 'active', 'completed', 'cancelled_by_customer', 'cancelled_by_provider', 'cancelled_by_admin'].includes(b.status)
    ).length;

    const retentionReasons: string[] = [];
    if (allUserBookings.length > 0) {
      retentionReasons.push(
        'Booking history references must be retained in anonymized form for marketplace audit and dispute defence.'
      );
    }
    if (historicalPaymentsCount > 0) {
      retentionReasons.push(
        'Payment transaction metadata, GST/commission ledger entries, and refund records must be retained under Indian tax and accounting laws.'
      );
    }

    return {
      checkedAt: new Date().toISOString(),
      userRole,
      activeBookingsCount: activeBookings.length,
      upcomingBookingsCount: upcomingBookings.length,
      overdueBookingsCount: overdueBookings.length,
      unresolvedCancellationsCount: unresolvedCancellations.length + unresolvedRefunds.length,
      openDisputesCount: openDisputes.length,
      activeListingsCount: activeListings.length,
      outstandingOwnerPayoutInr,
      historicalBookingsCount: allUserBookings.length,
      historicalPaymentsCount,
      hasBlockingObligations: blockingReasons.length > 0,
      blockingReasons,
      retentionRequired: retentionReasons.length > 0,
      retentionReasons,
    };
  }

  async submitDeletionRequest(params: {
    userId: string;
    userRole: string;
    userPublicRef?: string | null;
    reason: string;
    reauthenticatedAt?: string | null;
  }): Promise<{ success: boolean; request?: AccountDeletionRequest; error?: string }> {
    const cleanReason = params.reason.trim();
    if (cleanReason.length < 10 || cleanReason.length > 1000) {
      return {
        success: false,
        error: 'Please provide a clear reason for account deletion (10–1000 characters).',
      };
    }

    const existing = await this.getUserDeletionRequests(params.userId);
    const activeExisting = existing.find((r) =>
      ['pending', 'under_review', 'approved', 'processing'].includes(r.status)
    );
    if (activeExisting) {
      return {
        success: false,
        error: `An active deletion request (${activeExisting.request_reference}) is already ${activeExisting.status.replace(/_/g, ' ')}. Duplicate requests are not permitted.`,
      };
    }

    const obligations = await this.evaluateUserDeletionObligations(params.userId);
    const nowIso = new Date().toISOString();
    this.businessSettingsCache = null;
    const datePart = nowIso.slice(0, 10).replace(/-/g, '');
    const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
    const validUserId = ensureValidUuid(params.userId);

    const requestRecord: AccountDeletionRequest = {
      id: crypto.randomUUID(),
      request_reference: `DEL-${datePart}-${suffix}`,
      user_id: validUserId,
      user_public_ref: params.userPublicRef || null,
      user_role: params.userRole,
      reason: cleanReason,
      status: 'pending',
      reauthenticated_at: params.reauthenticatedAt || nowIso,
      requested_at: nowIso,
      reviewed_at: null,
      reviewed_by: null,
      completed_at: null,
      rejection_reason: null,
      retention_reason: obligations.retentionRequired
        ? obligations.retentionReasons.join(' ')
        : null,
      retention_review_date: obligations.retentionRequired
        ? new Date(Date.now() + 8 * 365 * 24 * 60 * 60 * 1000).toISOString()
        : null,
      obligations_snapshot: obligations,
      processing_summary: {},
      created_at: nowIso,
      updated_at: nowIso,
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('account_deletion_requests')
          .insert({
            id: requestRecord.id,
            request_reference: requestRecord.request_reference,
            user_id: requestRecord.user_id,
            user_public_ref: requestRecord.user_public_ref,
            user_role: requestRecord.user_role,
            reason: requestRecord.reason,
            status: 'pending',
            reauthenticated_at: requestRecord.reauthenticated_at,
            requested_at: requestRecord.requested_at,
            retention_reason: requestRecord.retention_reason,
            retention_review_date: requestRecord.retention_review_date,
            obligations_snapshot: requestRecord.obligations_snapshot,
          })
          .select()
          .single();

        if (error) {
          if (error.code === '23505') {
            return {
              success: false,
              error: 'You already have an active account deletion request in progress.',
            };
          }
          if (!this.isMissingTable(error)) {
            return { success: false, error: error.message };
          }
        } else if (data) {
          getInMemoryLegalStore().deletionRequests.set(data.id, data as AccountDeletionRequest);
          await this.recordLegalAuditLog({
            actorId: params.userId,
            actorRole: params.userRole,
            action: 'ACCOUNT_DELETION_REQUESTED',
            entityType: 'deletion_request',
            entityId: data.id,
            targetUserId: validUserId,
            details: `Submitted account deletion request ${requestRecord.request_reference} (blocking=${obligations.hasBlockingObligations}).`,
          });
          return { success: true, request: data as AccountDeletionRequest };
        }
      } catch (err: any) {
        return { success: false, error: err?.message || 'Failed to submit deletion request.' };
      }
    }

    getInMemoryLegalStore().deletionRequests.set(requestRecord.id, requestRecord);
    await this.recordLegalAuditLog({
      actorId: params.userId,
      actorRole: params.userRole,
      action: 'ACCOUNT_DELETION_REQUESTED',
      entityType: 'deletion_request',
      entityId: requestRecord.id,
      targetUserId: validUserId,
      details: `Submitted account deletion request ${requestRecord.request_reference}.`,
    });
    return { success: true, request: requestRecord };
  }

  async getUserDeletionRequests(userId: string): Promise<AccountDeletionRequest[]> {
    const validUserId = ensureValidUuid(userId);
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('account_deletion_requests')
          .select(
            'id, request_reference, user_id, user_public_ref, user_role, reason, status, reauthenticated_at, requested_at, reviewed_at, completed_at, rejection_reason, retention_reason, retention_review_date, obligations_snapshot, processing_summary, created_at, updated_at'
          )
          .eq('user_id', validUserId)
          .order('requested_at', { ascending: false });

        if (!error && data) {
          return data as AccountDeletionRequest[];
        }
      } catch {
        // Fallback
      }
    }

    return Array.from(getInMemoryLegalStore().deletionRequests.values())
      .filter((r) => r.user_id === userId || r.user_id === validUserId)
      .sort((a, b) => new Date(b.requested_at).getTime() - new Date(a.requested_at).getTime());
  }

  async getDeletionRequestById(requestId: string): Promise<AccountDeletionRequest | null> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('account_deletion_requests')
          .select('*')
          .eq('id', requestId)
          .maybeSingle();
        if (!error && data) return data as AccountDeletionRequest;
      } catch {
        // Fallback
      }
    }
    return getInMemoryLegalStore().deletionRequests.get(requestId) || null;
  }

  async listDeletionRequestsForAdmin(filters?: {
    userRole?: 'all' | 'customer' | 'provider';
    status?: DeletionRequestStatus | 'all';
    search?: string;
  }): Promise<AccountDeletionRequest[]> {
    let rows: AccountDeletionRequest[] = [];
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        let query = supabase
          .from('account_deletion_requests')
          .select('*')
          .order('requested_at', { ascending: false })
          .limit(200);
        if (filters?.userRole && filters.userRole !== 'all') {
          query = query.eq('user_role', filters.userRole);
        }
        if (filters?.status && filters.status !== 'all') {
          query = query.eq('status', filters.status);
        }
        const { data, error } = await query;
        if (!error && data) {
          rows = data as AccountDeletionRequest[];
        }
      } catch {
        rows = [];
      }
    } else {
      rows = Array.from(getInMemoryLegalStore().deletionRequests.values()).sort(
        (a, b) => new Date(b.requested_at).getTime() - new Date(a.requested_at).getTime()
      );
      if (filters?.userRole && filters.userRole !== 'all') {
        rows = rows.filter((r) => r.user_role === filters.userRole);
      }
      if (filters?.status && filters.status !== 'all') {
        rows = rows.filter((r) => r.status === filters.status);
      }
    }

    if (filters?.search?.trim()) {
      const q = filters.search.trim().toLowerCase();
      rows = rows.filter(
        (r) =>
          r.request_reference.toLowerCase().includes(q) ||
          r.id.toLowerCase().includes(q) ||
          (r.user_public_ref || '').toLowerCase().includes(q)
      );
    }

    const userIds = Array.from(new Set(rows.map((r) => r.user_id).filter(Boolean))) as string[];
    const profiles = await repository.getProfilesByIds(userIds);
    const profileMap = new Map(profiles.map((p) => [p.id, p]));

    return rows.map((r) => {
      const p = r.user_id ? profileMap.get(r.user_id) : undefined;
      return {
        ...r,
        user_summary: {
          public_id: r.user_public_ref || p?.customer_public_id || null,
          role: r.user_role,
          status: p?.status || (r.status === 'completed' ? 'deleted' : 'active'),
          masked_name: p?.full_name ? maskCustomerDisplayName(p.full_name) : 'Anonymized / Removed',
        },
      };
    });
  }

  async getDeletionAdminNotes(requestId: string): Promise<AccountDeletionAdminNote[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('account_deletion_admin_notes')
          .select('*')
          .eq('deletion_request_id', requestId)
          .order('created_at', { ascending: false });
        if (!error && data) return data as AccountDeletionAdminNote[];
      } catch {
        // Fallback
      }
    }
    return getInMemoryLegalStore().deletionAdminNotes.filter(
      (n) => n.deletion_request_id === requestId
    );
  }

  async addDeletionAdminNote(params: {
    deletionRequestId: string;
    authorId: string;
    authorRole: string;
    note: string;
  }): Promise<{ success: boolean; error?: string }> {
    const clean = params.note.trim();
    if (!clean) return { success: false, error: 'Note cannot be empty.' };

    const noteObj: AccountDeletionAdminNote = {
      id: crypto.randomUUID(),
      deletion_request_id: params.deletionRequestId,
      author_id: ensureValidUuid(params.authorId),
      author_role: params.authorRole,
      note: clean,
      created_at: new Date().toISOString(),
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { error } = await supabase.from('account_deletion_admin_notes').insert({
          id: noteObj.id,
          deletion_request_id: noteObj.deletion_request_id,
          author_id: noteObj.author_id,
          author_role: noteObj.author_role,
          note: noteObj.note,
        });
        if (error && !this.isMissingTable(error)) {
          return { success: false, error: error.message };
        }
      } catch (err: any) {
        return { success: false, error: err?.message || 'Failed to save admin note.' };
      }
    }

    getInMemoryLegalStore().deletionAdminNotes.unshift(noteObj);
    return { success: true };
  }

  async reviewDeletionRequest(params: {
    requestId: string;
    decision: 'under_review' | 'approved' | 'rejected';
    adminId: string;
    adminRole: string;
    rejectionReason?: string;
    retentionReason?: string;
    internalNote?: string;
  }): Promise<{ success: boolean; request?: AccountDeletionRequest; error?: string }> {
    const existing = await this.getDeletionRequestById(params.requestId);
    if (!existing) {
      return { success: false, error: 'Deletion request not found.' };
    }

    if (['completed', 'rejected', 'processing'].includes(existing.status)) {
      return {
        success: false,
        error: `Deletion request is already in status '${existing.status}' and cannot transition to '${params.decision}'.`,
      };
    }

    if (params.decision === 'rejected' && (!params.rejectionReason || params.rejectionReason.trim().length < 5)) {
      return {
        success: false,
        error: 'A clear reason (minimum 5 characters) is required when rejecting a deletion request.',
      };
    }

    const liveObligations = existing.user_id
      ? await this.evaluateUserDeletionObligations(existing.user_id)
      : (existing.obligations_snapshot as AccountDeletionObligationsSnapshot);

    if (params.decision === 'approved' && liveObligations?.hasBlockingObligations) {
      return {
        success: false,
        error: `Cannot approve deletion while active obligations remain: ${liveObligations.blockingReasons.join(' ')}`,
      };
    }

    const nowIso = new Date().toISOString();
    this.businessSettingsCache = null;
    const updates: Partial<AccountDeletionRequest> = {
      status: params.decision,
      reviewed_at: nowIso,
      reviewed_by: ensureValidUuid(params.adminId),
      obligations_snapshot: liveObligations,
      updated_at: nowIso,
    };

    if (params.decision === 'rejected') {
      updates.rejection_reason = params.rejectionReason!.trim();
    }
    if (params.retentionReason?.trim()) {
      updates.retention_reason = params.retentionReason.trim();
    }

    const supabase = this.getAdminClient();
    let updatedReq: AccountDeletionRequest = { ...existing, ...updates };
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('account_deletion_requests')
          .update(updates)
          .eq('id', existing.id)
          .select()
          .single();
        if (error && !this.isMissingTable(error)) {
          return { success: false, error: error.message };
        }
        if (data) {
          updatedReq = data as AccountDeletionRequest;
        }
      } catch (err: any) {
        return { success: false, error: err?.message || 'Failed to update deletion request.' };
      }
    }

    getInMemoryLegalStore().deletionRequests.set(updatedReq.id, updatedReq);

    if (params.internalNote?.trim()) {
      await this.addDeletionAdminNote({
        deletionRequestId: existing.id,
        authorId: params.adminId,
        authorRole: params.adminRole,
        note: params.internalNote.trim(),
      });
    }

    await this.recordLegalAuditLog({
      actorId: params.adminId,
      actorRole: params.adminRole,
      action: `DELETION_REQUEST_${params.decision.toUpperCase()}`,
      entityType: 'deletion_request',
      entityId: existing.id,
      targetUserId: existing.user_id || null,
      details: `Administrator marked deletion request ${existing.request_reference} as ${params.decision}.`,
    });

    return { success: true, request: updatedReq };
  }

  async updateDeletionRequestProcessingState(params: {
    requestId: string;
    status: DeletionRequestStatus;
    processingSummary?: Record<string, unknown>;
    retentionReason?: string | null;
    completedAt?: string | null;
    clearUserId?: boolean;
  }): Promise<void> {
    const nowIso = new Date().toISOString();
    this.businessSettingsCache = null;
    const existing = await this.getDeletionRequestById(params.requestId);
    const updates: Record<string, unknown> = {
      status: params.status,
      updated_at: nowIso,
    };
    if (params.processingSummary !== undefined) updates.processing_summary = params.processingSummary;
    if (params.retentionReason !== undefined) updates.retention_reason = params.retentionReason;
    if (params.completedAt !== undefined) updates.completed_at = params.completedAt;
    if (params.clearUserId) updates.user_id = null;

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        await supabase.from('account_deletion_requests').update(updates).eq('id', params.requestId);
      } catch (err: any) {
        console.warn('[LegalRepo] updateDeletionRequestProcessingState notice:', err?.message);
      }
    }

    if (existing) {
      getInMemoryLegalStore().deletionRequests.set(params.requestId, {
        ...existing,
        ...updates,
      } as AccountDeletionRequest);
    }
  }

  // =========================================================================
  // 6. DATA RETENTION RECORDS & AUDIT LOGS
  // =========================================================================
  async recordDataRetentionEntry(params: {
    deletionRequestId?: string | null;
    subjectRef: string;
    dataCategory: DataRetentionRecord['data_category'];
    legalBasis: string;
    retentionReviewDate: string;
    notes?: string | null;
  }): Promise<DataRetentionRecord> {
    const nowIso = new Date().toISOString();
    this.businessSettingsCache = null;
    const record: DataRetentionRecord = {
      id: crypto.randomUUID(),
      deletion_request_id: params.deletionRequestId || null,
      subject_ref: params.subjectRef,
      data_category: params.dataCategory,
      legal_basis: params.legalBasis,
      retention_review_date: params.retentionReviewDate,
      status: 'retained',
      notes: params.notes || null,
      created_at: nowIso,
      updated_at: nowIso,
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('data_retention_records')
          .insert({
            id: record.id,
            deletion_request_id: record.deletion_request_id,
            subject_ref: record.subject_ref,
            data_category: record.data_category,
            legal_basis: record.legal_basis,
            retention_review_date: record.retention_review_date,
            status: 'retained',
            notes: record.notes,
          })
          .select()
          .single();
        if (!error && data) {
          getInMemoryLegalStore().retentionRecords.unshift(data as DataRetentionRecord);
          return data as DataRetentionRecord;
        }
      } catch {
        // Fallback
      }
    }

    getInMemoryLegalStore().retentionRecords.unshift(record);
    return record;
  }

  async listDataRetentionRecordsForAdmin(): Promise<DataRetentionRecord[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('data_retention_records')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(200);
        if (!error && data) return data as DataRetentionRecord[];
      } catch {
        // Fallback
      }
    }
    return [...getInMemoryLegalStore().retentionRecords];
  }

  async recordLegalAuditLog(params: {
    actorId?: string | null;
    actorRole: string;
    action: string;
    entityType: LegalAuditLog['entity_type'];
    entityId: string;
    targetUserId?: string | null;
    details: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    // Sanitize metadata so passwords, tokens, or raw credentials never enter audit logs
    const safeMetadata: Record<string, unknown> = {};
    if (params.metadata) {
      for (const [k, v] of Object.entries(params.metadata)) {
        const lower = k.toLowerCase();
        if (
          lower.includes('password') ||
          lower.includes('token') ||
          lower.includes('secret') ||
          lower.includes('otp')
        ) {
          continue;
        }
        safeMetadata[k] = v;
      }
    }

    const entry: LegalAuditLog = {
      id: crypto.randomUUID(),
      actor_id: params.actorId ? ensureValidUuid(params.actorId) : null,
      actor_role: params.actorRole,
      action: params.action,
      entity_type: params.entityType,
      entity_id: params.entityId,
      target_user_id: params.targetUserId ? ensureValidUuid(params.targetUserId) : null,
      details: params.details,
      metadata: safeMetadata,
      created_at: new Date().toISOString(),
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        await supabase.from('legal_audit_logs').insert({
          id: entry.id,
          actor_id: entry.actor_id,
          actor_role: entry.actor_role,
          action: entry.action,
          entity_type: entry.entity_type,
          entity_id: entry.entity_id,
          target_user_id: entry.target_user_id,
          details: entry.details,
          metadata: entry.metadata,
        });
      } catch {
        // Non-blocking
      }
    }

    getInMemoryLegalStore().auditLogs.unshift(entry);
  }

  async listLegalAuditLogsForAdmin(limit = 150): Promise<LegalAuditLog[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('legal_audit_logs')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(limit);
        if (!error && data) return data as LegalAuditLog[];
      } catch {
        // Fallback
      }
    }
    return getInMemoryLegalStore().auditLogs.slice(0, limit);
  }
}

export const legalRepository = new LegalRepository();
