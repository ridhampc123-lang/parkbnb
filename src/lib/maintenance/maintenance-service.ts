import { NextResponse } from 'next/server';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { getSupabaseServerClient } from '@/lib/supabase/server';
import { isStaffRole } from '@/lib/auth/rbac';
import { realtimeBus } from '@/lib/realtime/event-bus';
import { UserRole } from '@/types/database';

export interface MaintenanceState {
  enabled: boolean;
  supportHotline: string;
  supportEmail: string;
  updatedAt?: string;
}

export const MAINTENANCE_BLOCK_MESSAGE =
  'ParkBnB is currently undergoing scheduled platform maintenance. Customer and Owner services are temporarily paused.';

function ensureValidUuid(id?: string | null): string | null {
  if (!id) return null;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return id.toLowerCase();
  }
  return null;
}

const MAINTENANCE_ROW_ID = 'system_maintenance';
const MAINTENANCE_ON_MARKER = 'MAINTENANCE_ON';
const MAINTENANCE_OFF_MARKER = 'MAINTENANCE_OFF';

let maintenanceStateCache: { state: MaintenanceState; expiresAt: number } | null = null;

/**
 * Reads authoritative maintenance state from Supabase (`platform_settings`, or `legal_business_settings`
 * marker row when `platform_settings` is not yet migrated), keeping local store synchronized.
 */
export async function getMaintenanceState(forceFresh = false): Promise<MaintenanceState> {
  if (
    !forceFresh &&
    process.env.NODE_ENV !== 'test' &&
    maintenanceStateCache &&
    Date.now() < maintenanceStateCache.expiresAt
  ) {
    return maintenanceStateCache.state;
  }

  const store = getLocalStore();
  const local = store.getPlatformSettings();

  if (getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test') {
    try {
      const client = getSupabaseServiceRoleClient() || (await getSupabaseServerClient());
      if (client) {
        const { data, error } = await client
          .from('platform_settings')
          .select('emergency_maintenance_mode, support_hotline, support_email, updated_at')
          .eq('id', 'default')
          .maybeSingle();

        if (!error && data) {
          const enabled = Boolean(data.emergency_maintenance_mode);
          const supportHotline = String(data.support_hotline || local.supportHotline || '+91 79 4900 1234');
          const supportEmail = String(data.support_email || local.supportEmail || 'ops@parkbnb.in');

          if (local.emergencyMaintenanceMode !== enabled) {
            store.updatePlatformSettings({
              emergencyMaintenanceMode: enabled,
              supportHotline,
              supportEmail,
            });
          }

          const state: MaintenanceState = {
            enabled,
            supportHotline,
            supportEmail,
            updatedAt: data.updated_at || undefined,
          };
          maintenanceStateCache = { state, expiresAt: Date.now() + 10_000 };
          return state;
        }

        // Fallback when `platform_settings` is not yet migrated in Supabase:
        // read authoritative live row `legal_business_settings(id = 'system_maintenance')`.
        const { data: markerRow, error: markerErr } = await client
          .from('legal_business_settings')
          .select('brand_name, support_phone, support_email, updated_at')
          .eq('id', MAINTENANCE_ROW_ID)
          .maybeSingle();

        if (!markerErr && markerRow) {
          const enabled = markerRow.brand_name === MAINTENANCE_ON_MARKER;
          const supportHotline = String(markerRow.support_phone || local.supportHotline || '+91 79 4900 1234');
          const supportEmail = String(markerRow.support_email || local.supportEmail || 'ops@parkbnb.in');

          if (local.emergencyMaintenanceMode !== enabled) {
            store.updatePlatformSettings({
              emergencyMaintenanceMode: enabled,
              supportHotline,
              supportEmail,
            });
          }

          const state: MaintenanceState = {
            enabled,
            supportHotline,
            supportEmail,
            updatedAt: markerRow.updated_at || undefined,
          };
          maintenanceStateCache = { state, expiresAt: Date.now() + 10_000 };
          return state;
        }
      }
    } catch {
      // Fall back to local store state if DB query fails transiently
    }
  }

  const fallbackState: MaintenanceState = {
    enabled: Boolean(local.emergencyMaintenanceMode),
    supportHotline: local.supportHotline || '+91 79 4900 1234',
    supportEmail: local.supportEmail || 'ops@parkbnb.in',
  };
  if (process.env.NODE_ENV !== 'test') {
    maintenanceStateCache = { state: fallbackState, expiresAt: Date.now() + 10_000 };
  }
  return fallbackState;
}

/**
 * Persists emergency maintenance mode across Supabase (`platform_settings` + `legal_business_settings` marker)
 * and local store, records an audit event, and broadcasts a realtime `system` event to all open tabs.
 */
export async function setMaintenanceMode(params: {
  enabled: boolean;
  adminId?: string | null;
  adminEmail?: string | null;
}): Promise<MaintenanceState> {
  const store = getLocalStore();
  const adminEmail = params.adminEmail || 'admin@parkbnb.in';
  const current = store.getPlatformSettings();

  const updated = store.updatePlatformSettings(
    { emergencyMaintenanceMode: params.enabled },
    adminEmail
  );
  store.saveToDisk(true);
  maintenanceStateCache = null;

  const nowIso = new Date().toISOString();
  const hotline = updated.supportHotline || current.supportHotline || '+91 79 4900 1234';
  const email = updated.supportEmail || current.supportEmail || 'ops@parkbnb.in';

  if (getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test') {
    try {
      const client = getSupabaseServiceRoleClient() || (await getSupabaseServerClient());
      if (client) {
        const [psRes, lbsRes] = await Promise.allSettled([
          client.from('platform_settings').upsert({
            id: 'default',
            emergency_maintenance_mode: params.enabled,
            support_hotline: hotline,
            support_email: email,
            updated_by: ensureValidUuid(params.adminId),
            updated_at: nowIso,
          }),
          client.from('legal_business_settings').upsert({
            id: MAINTENANCE_ROW_ID,
            brand_name: params.enabled ? MAINTENANCE_ON_MARKER : MAINTENANCE_OFF_MARKER,
            support_phone: hotline,
            support_email: email,
            updated_by: ensureValidUuid(params.adminId),
            updated_at: nowIso,
          }),
        ]);
        if (psRes.status === 'fulfilled' && psRes.value.error && psRes.value.error.code !== 'PGRST205') {
          console.warn('[MaintenanceService] platform_settings upsert notice:', psRes.value.error.message);
        }
        if (lbsRes.status === 'fulfilled' && lbsRes.value.error) {
          console.warn('[MaintenanceService] marker row upsert notice:', lbsRes.value.error.message);
        }
      }
    } catch (err) {
      console.warn('[MaintenanceService] Failed to persist maintenance mode to Supabase:', err);
    }
  }

  store.recordAuditLog({
    operator_email: adminEmail,
    action: params.enabled ? 'MAINTENANCE_MODE_ENABLED' : 'MAINTENANCE_MODE_DISABLED',
    category: 'settings',
    details: params.enabled
      ? 'Administrator enabled root platform maintenance mode. Customer and Owner panels locked immediately.'
      : 'Administrator disabled platform maintenance mode. Normal operations restored.',
  });

  realtimeBus.emit({
    domain: 'system',
    action: params.enabled ? 'MAINTENANCE_ENABLED' : 'MAINTENANCE_DISABLED',
    isPublic: true,
    patch: {
      emergencyMaintenanceMode: params.enabled,
      supportHotline: updated.supportHotline,
      supportEmail: updated.supportEmail,
    },
  });

  return {
    enabled: params.enabled,
    supportHotline: updated.supportHotline,
    supportEmail: updated.supportEmail,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Syncs non-QuickBook platform settings fields to `platform_settings` table in Supabase as well.
 */
export async function syncPlatformSettingsToDb(params: {
  settings: {
    platformCommissionRate: number;
    gstRate: number;
    temporaryHoldMinutes: number;
    cancellationWindowHours: number;
    emergencyMaintenanceMode: boolean;
    supportHotline: string;
    supportEmail: string;
  };
  adminId?: string | null;
}): Promise<void> {
  if (!getSupabaseConfigStatus().isConfigured || process.env.NODE_ENV === 'test') return;
  maintenanceStateCache = null;
  const nowIso = new Date().toISOString();
  try {
    const client = getSupabaseServiceRoleClient() || (await getSupabaseServerClient());
    if (!client) return;
    await Promise.allSettled([
      client.from('platform_settings').upsert({
        id: 'default',
        platform_commission_rate: params.settings.platformCommissionRate,
        gst_rate: params.settings.gstRate,
        temporary_hold_minutes: params.settings.temporaryHoldMinutes,
        cancellation_window_hours: params.settings.cancellationWindowHours,
        emergency_maintenance_mode: params.settings.emergencyMaintenanceMode,
        support_hotline: params.settings.supportHotline,
        support_email: params.settings.supportEmail,
        updated_by: ensureValidUuid(params.adminId),
        updated_at: nowIso,
      }),
      client.from('legal_business_settings').upsert({
        id: MAINTENANCE_ROW_ID,
        brand_name: params.settings.emergencyMaintenanceMode
          ? MAINTENANCE_ON_MARKER
          : MAINTENANCE_OFF_MARKER,
        support_phone: params.settings.supportHotline,
        support_email: params.settings.supportEmail,
        updated_by: ensureValidUuid(params.adminId),
        updated_at: nowIso,
      }),
    ]);
  } catch (err) {
    console.warn('[MaintenanceService] syncPlatformSettingsToDb error:', err);
  }
}

/**
 * Server Action & API guard: returns `{ blocked: true, error }` when maintenance mode is active
 * and the caller is NOT an authenticated staff/admin user.
 */
export async function checkMaintenanceGuard(
  role?: UserRole | string | null,
  options?: { allowStaff?: boolean }
): Promise<{ blocked: boolean; error?: string; state: MaintenanceState }> {
  const state = await getMaintenanceState();
  const allowStaff = options?.allowStaff !== false;
  if (state.enabled && !(allowStaff && isStaffRole(role))) {
    return {
      blocked: true,
      error: MAINTENANCE_BLOCK_MESSAGE,
      state,
    };
  }
  return { blocked: false, state };
}

/**
 * Returns a 503 JSON response when maintenance mode is active and caller is not staff.
 */
export async function rejectIfMaintenanceForApi(
  role?: UserRole | string | null
): Promise<NextResponse | null> {
  const guard = await checkMaintenanceGuard(role);
  if (!guard.blocked) return null;
  return NextResponse.json(
    {
      error: MAINTENANCE_BLOCK_MESSAGE,
      maintenanceMode: true,
    },
    {
      status: 503,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      },
    }
  );
}

/**
 * Convenience guard for Next.js Server Actions returning `{ error: string } | null`.
 */
export async function ensureServiceNotInMaintenance(
  role?: UserRole | string | null
): Promise<{ error: string } | null> {
  const guard = await checkMaintenanceGuard(role);
  return guard.blocked ? { error: guard.error || MAINTENANCE_BLOCK_MESSAGE } : null;
}
