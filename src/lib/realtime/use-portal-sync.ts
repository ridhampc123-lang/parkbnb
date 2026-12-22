'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  createUniqueRealtimeChannel,
  removeRealtimeChannelSafely,
} from '@/lib/supabase/realtime-channel';
import type { RealtimePortalEvent, RealtimeDomain } from '@/lib/realtime/event-bus';

export const PORTAL_REALTIME_EVENT_NAME = 'parkbnb:realtime';

export type { RealtimePortalEvent, RealtimeDomain };

export function dispatchPortalRealtimeEvent(event: Partial<RealtimePortalEvent> & { domain: RealtimeDomain; action: string }) {
  if (typeof window === 'undefined') return;
  const fullEvent: RealtimePortalEvent = {
    revision: event.revision || Date.now(),
    timestamp: event.timestamp || new Date().toISOString(),
    ...event,
  };
  window.dispatchEvent(new CustomEvent<RealtimePortalEvent>(PORTAL_REALTIME_EVENT_NAME, { detail: fullEvent }));
}

export function subscribePortalRealtimeEvents(
  handler: (event: RealtimePortalEvent) => void,
  domains?: RealtimeDomain[]
): () => void {
  if (typeof window === 'undefined') return () => {};

  const listener = (e: Event) => {
    const detail = (e as CustomEvent<RealtimePortalEvent>).detail;
    if (!detail) return;
    if (domains && domains.length > 0 && !domains.includes(detail.domain)) return;
    handler(detail);
  };

  window.addEventListener(PORTAL_REALTIME_EVENT_NAME, listener);
  return () => window.removeEventListener(PORTAL_REALTIME_EVENT_NAME, listener);
}

// Shared module-level EventSource singleton so multiple hooks/guards reuse one SSE connection per tab
type SseSyncHandler = (evt: RealtimePortalEvent) => void;
let sharedEventSource: EventSource | null = null;
let sharedEventSourceRefCount = 0;
let latestSseRevision = 0;
const sseSyncListeners = new Set<SseSyncHandler>();

export function isSharedSseOpen(): boolean {
  return typeof EventSource !== 'undefined' && sharedEventSource?.readyState === EventSource.OPEN;
}

export function acquireSharedPortalEventSource(
  onSseSync?: SseSyncHandler
): () => void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
    return () => {};
  }

  if (onSseSync) {
    sseSyncListeners.add(onSseSync);
  }

  if (!sharedEventSource || sharedEventSource.readyState === EventSource.CLOSED) {
    try {
      sharedEventSource = new EventSource('/api/realtime/stream', { withCredentials: true });
      sharedEventSource.addEventListener('connected', (msg: MessageEvent) => {
        try {
          const parsed = JSON.parse(msg.data);
          if (typeof parsed.revision === 'number' && parsed.revision > latestSseRevision) {
            latestSseRevision = parsed.revision;
          }
          if (typeof parsed.maintenanceMode === 'boolean') {
            dispatchPortalRealtimeEvent({
              domain: 'system',
              action: parsed.maintenanceMode ? 'MAINTENANCE_ENABLED' : 'MAINTENANCE_DISABLED',
              isPublic: true,
              patch: { emergencyMaintenanceMode: parsed.maintenanceMode },
            });
          }
        } catch {
          // Ignore malformed connect payload
        }
      });
      sharedEventSource.addEventListener('update', (msg: MessageEvent) => {
        try {
          const evt = JSON.parse(msg.data) as RealtimePortalEvent;
          if (evt.revision && evt.revision > latestSseRevision) {
            latestSseRevision = evt.revision;
          }
          // Broadcast once to window listeners (components using subscribePortalRealtimeEvents)
          dispatchPortalRealtimeEvent(evt);
          // Notify hook-level router/revision listeners directly without re-dispatching window events
          for (const listener of sseSyncListeners) {
            listener(evt);
          }
        } catch {
          // Ignore malformed event payload
        }
      });
    } catch {
      sharedEventSource = null;
    }
  }

  sharedEventSourceRefCount += 1;

  return () => {
    if (onSseSync) {
      sseSyncListeners.delete(onSseSync);
    }
    sharedEventSourceRefCount = Math.max(0, sharedEventSourceRefCount - 1);
    if (sharedEventSourceRefCount === 0 && sharedEventSource) {
      sharedEventSource.close();
      sharedEventSource = null;
    }
  };
}

interface UsePortalRealtimeSyncOptions {
  userId?: string | null;
  role: 'customer' | 'provider' | 'admin' | 'public';
  autoRefreshRouter?: boolean;
}

/**
 * Multi-layer cross-panel realtime sync:
 * 1. Instant SSE stream (/api/realtime/stream) -> <15ms cross-tab/cross-browser updates in Node/dev
 * 2. Supabase Realtime WebSockets (postgres_changes) -> multi-container cloud live sync
 * 3. Lightweight revision cursor delta check (/api/realtime/sync?sinceRev=...) on focus/reconnect
 */
export function usePortalRealtimeSync({
  userId,
  role,
  autoRefreshRouter = true,
}: UsePortalRealtimeSyncOptions) {
  const router = useRouter();
  const revisionRef = useRef<number>(0);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncInFlightRef = useRef<boolean>(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (role !== 'public' && !userId) return;

    let disposed = false;

    const scheduleRouterRefresh = () => {
      if (!autoRefreshRouter || disposed) return;
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => {
        if (!disposed) {
          router.refresh();
        }
      }, 160);
    };

    const handleIncomingEvent = (evt: RealtimePortalEvent, shouldDispatchWindowEvent = true) => {
      if (disposed) return;
      if (evt.revision && evt.revision > revisionRef.current) {
        revisionRef.current = evt.revision;
      }
      if (shouldDispatchWindowEvent) {
        dispatchPortalRealtimeEvent(evt);
      }
      // Never call router.refresh() when entering maintenance mode: MaintenanceGuard locks the UI in-place
      // and firing an RSC refresh on another route segment would race into middleware's /maintenance rewrite.
      if (evt.domain === 'system' && evt.patch?.emergencyMaintenanceMode === true) {
        return;
      }
      // Only force router.refresh for operational domains relevant to current view
      if (
        role !== 'public' ||
        evt.isPublic ||
        evt.domain === 'space' ||
        evt.domain === 'booking' ||
        evt.domain === 'system' ||
        evt.domain === 'guide' ||
        evt.domain === 'legal' ||
        evt.domain === 'location'
      ) {
        scheduleRouterRefresh();
      }
    };

    // Layer 1: Shared Server-Sent Events (/api/realtime/stream)
    // Shared SSE already calls dispatchPortalRealtimeEvent; pass shouldDispatchWindowEvent=false to avoid redundant dispatches.
    const releaseSse = acquireSharedPortalEventSource((evt) => {
      handleIncomingEvent(evt, false);
    });
    if (latestSseRevision > revisionRef.current) {
      revisionRef.current = latestSseRevision;
    }

    // Layer 2: Lightweight delta check on visibility/focus/reconnect + backup heartbeat only when SSE isn't open
    const checkDeltaSync = async () => {
      if (disposed || syncInFlightRef.current || document.visibilityState !== 'visible') return;
      syncInFlightRef.current = true;
      try {
        const rev = revisionRef.current;
        const res = await fetch(`/api/realtime/sync?sinceRev=${rev}`, {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const data = await res.json();
        if (typeof data.revision === 'number' && data.revision > revisionRef.current) {
          revisionRef.current = data.revision;
        }
        if (typeof data.maintenanceMode === 'boolean') {
          dispatchPortalRealtimeEvent({
            domain: 'system',
            action: data.maintenanceMode ? 'MAINTENANCE_ENABLED' : 'MAINTENANCE_DISABLED',
            isPublic: true,
            patch: { emergencyMaintenanceMode: data.maintenanceMode },
          });
        }
        if (data.changed && Array.isArray(data.events)) {
          for (const evt of data.events as RealtimePortalEvent[]) {
            handleIncomingEvent(evt);
          }
        }
      } catch {
        // Offline / slow network tolerant
      } finally {
        syncInFlightRef.current = false;
      }
    };

    const onFocus = () => {
      void checkDeltaSync();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkDeltaSync();
      }
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    const deltaInterval = setInterval(() => {
      if (!isSharedSseOpen() && document.visibilityState === 'visible') {
        void checkDeltaSync();
      }
    }, 30_000);

    // Layer 3: Supabase Realtime WebSockets (dynamically imported so public routes skip @supabase/supabase-js initial bundle)
    let supabaseClientRef: any = null;
    let rtChannel: any = null;

    const connectSupabaseRealtime = async () => {
      if (disposed) return;
      try {
        const { getSupabaseBrowserClient } = await import('@/lib/supabase/client');
        if (disposed) return;
        const supabase = getSupabaseBrowserClient();
        if (!supabase) return;
        supabaseClientRef = supabase;
        const ch = createUniqueRealtimeChannel(supabase, `portal-sync-${role}-${userId || 'public'}`);
        ch.on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'platform_settings', filter: 'id=eq.default' },
          (payload: any) => {
            const nextRow = payload?.new || {};
            const oldRow = payload?.old || {};
            const enabled = Boolean(nextRow.emergency_maintenance_mode);
            const maintChanged =
              typeof oldRow.emergency_maintenance_mode === 'boolean' &&
              Boolean(oldRow.emergency_maintenance_mode) !== enabled;
            handleIncomingEvent({
              revision: Date.now(),
              timestamp: new Date().toISOString(),
              domain: 'system',
              action: maintChanged
                ? enabled
                  ? 'MAINTENANCE_ENABLED'
                  : 'MAINTENANCE_DISABLED'
                : 'PLATFORM_SETTINGS_UPDATED',
              isPublic: true,
              patch: {
                emergencyMaintenanceMode: enabled,
                platformCommissionRate:
                  typeof nextRow.platform_commission_rate === 'number'
                    ? nextRow.platform_commission_rate / 100
                    : undefined,
                gstRate: typeof nextRow.gst_rate === 'number' ? nextRow.gst_rate / 100 : undefined,
                temporaryHoldMinutes: nextRow.temporary_hold_minutes,
                cancellationWindowHours: nextRow.cancellation_window_hours,
                supportHotline: nextRow.support_hotline,
                supportEmail: nextRow.support_email,
              },
            });
          }
        ).on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'legal_business_settings', filter: 'id=eq.system_maintenance' },
          (payload: any) => {
            const enabled = payload?.new?.brand_name === 'MAINTENANCE_ON';
            handleIncomingEvent({
              revision: Date.now(),
              timestamp: new Date().toISOString(),
              domain: 'system',
              action: enabled ? 'MAINTENANCE_ENABLED' : 'MAINTENANCE_DISABLED',
              isPublic: true,
              patch: {
                emergencyMaintenanceMode: enabled,
                supportHotline: payload?.new?.support_phone,
                supportEmail: payload?.new?.support_email,
              },
            });
          }
        );
        if (role === 'customer' && userId) {
          ch.on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'bookings', filter: `customer_id=eq.${userId}` },
            (payload: any) => {
              handleIncomingEvent({
                revision: Date.now(),
                timestamp: new Date().toISOString(),
                domain: 'booking',
                action: String(payload?.new?.checkout_status || payload?.new?.status || payload?.eventType || 'updated'),
                entityId: payload?.new?.id || payload?.old?.id,
                bookingId: payload?.new?.id || payload?.old?.id,
                customerId: userId,
                patch: payload?.new,
              });
            }
          ).on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'cancellation_requests', filter: `customer_id=eq.${userId}` },
            (payload: any) => {
              handleIncomingEvent({
                revision: Date.now(),
                timestamp: new Date().toISOString(),
                domain: 'cancellation',
                action: String(payload?.new?.status || payload?.eventType || 'updated'),
                entityId: payload?.new?.id,
                bookingId: payload?.new?.booking_id,
                customerId: userId,
              });
            }
          ).on(
            'postgres_changes',
            { event: 'INSERT', schema: 'public', table: 'booking_messages' },
            (payload: any) => {
              handleIncomingEvent({
                revision: Date.now(),
                timestamp: new Date().toISOString(),
                domain: 'message',
                action: 'NEW_MESSAGE',
                entityId: payload?.new?.id,
                bookingId: payload?.new?.booking_id,
                customerId: userId,
                patch: { message: payload?.new },
              });
            }
          ).on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'profiles', filter: `id=eq.${userId}` },
            (payload: any) => {
              handleIncomingEvent({
                revision: Date.now(),
                timestamp: new Date().toISOString(),
                domain: 'user',
                action: 'USER_PROFILE_UPDATED',
                entityId: userId,
                userId,
                patch: payload?.new,
              });
            }
          );
        } else if (role === 'provider' && userId) {
          ch.on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'bookings', filter: `provider_id=eq.${userId}` },
            (payload: any) => {
              handleIncomingEvent({
                revision: Date.now(),
                timestamp: new Date().toISOString(),
                domain: 'booking',
                action: String(payload?.new?.checkout_status || payload?.new?.status || payload?.eventType || 'updated'),
                entityId: payload?.new?.id || payload?.old?.id,
                bookingId: payload?.new?.id || payload?.old?.id,
                providerId: userId,
                patch: payload?.new,
              });
            }
          ).on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'parking_spaces', filter: `provider_id=eq.${userId}` },
            (payload: any) => {
              handleIncomingEvent({
                revision: Date.now(),
                timestamp: new Date().toISOString(),
                domain: 'space',
                action: String(payload?.eventType || 'updated'),
                entityId: payload?.new?.id,
                spaceId: payload?.new?.id,
                providerId: userId,
              });
            }
          ).on(
            'postgres_changes',
            { event: 'INSERT', schema: 'public', table: 'booking_messages' },
            (payload: any) => {
              handleIncomingEvent({
                revision: Date.now(),
                timestamp: new Date().toISOString(),
                domain: 'message',
                action: 'NEW_MESSAGE',
                entityId: payload?.new?.id,
                bookingId: payload?.new?.booking_id,
                providerId: userId,
                patch: { message: payload?.new },
              });
            }
          ).on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'provider_profiles', filter: `id=eq.${userId}` },
            (payload: any) => {
              handleIncomingEvent({
                revision: Date.now(),
                timestamp: new Date().toISOString(),
                domain: 'verification',
                action: 'PROVIDER_PROFILE_UPDATED',
                entityId: userId,
                providerId: userId,
                patch: payload?.new,
              });
            }
          ).on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'profiles', filter: `id=eq.${userId}` },
            (payload: any) => {
              handleIncomingEvent({
                revision: Date.now(),
                timestamp: new Date().toISOString(),
                domain: 'user',
                action: 'USER_PROFILE_UPDATED',
                entityId: userId,
                userId,
                patch: payload?.new,
              });
            }
          );
        } else if (role === 'admin') {
          const forwardAdmin = (domain: RealtimeDomain) => (payload: any) => {
            handleIncomingEvent({
              revision: Date.now(),
              timestamp: new Date().toISOString(),
              domain,
              action: String(payload?.eventType || 'updated'),
              entityId: payload?.new?.id || payload?.old?.id,
              bookingId: payload?.new?.booking_id || (domain === 'booking' ? payload?.new?.id : undefined),
              spaceId: payload?.new?.space_id || (domain === 'space' ? payload?.new?.id : undefined),
              patch: payload?.new,
            });
          };
          ch.on('postgres_changes', { event: '*', schema: 'public', table: 'bookings' }, forwardAdmin('booking'))
            .on('postgres_changes', { event: '*', schema: 'public', table: 'parking_spaces' }, forwardAdmin('space'))
            .on('postgres_changes', { event: '*', schema: 'public', table: 'cancellation_requests' }, forwardAdmin('cancellation'))
            .on('postgres_changes', { event: '*', schema: 'public', table: 'support_tickets' }, forwardAdmin('dispute'))
            .on('postgres_changes', { event: '*', schema: 'public', table: 'provider_profiles' }, forwardAdmin('verification'))
            .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, forwardAdmin('user'))
            .on('postgres_changes', { event: '*', schema: 'public', table: 'refund_entities' }, forwardAdmin('cancellation'))
            .on('postgres_changes', { event: '*', schema: 'public', table: 'ledger_entries' }, forwardAdmin('payout'))
            .on('postgres_changes', { event: '*', schema: 'public', table: 'legal_documents' }, forwardAdmin('legal'))
            .on('postgres_changes', { event: '*', schema: 'public', table: 'account_deletion_requests' }, forwardAdmin('legal'))
            .on('postgres_changes', { event: '*', schema: 'public', table: 'how_it_works_guides' }, forwardAdmin('guide'))
            .on('postgres_changes', { event: '*', schema: 'public', table: 'quick_book_settings' }, forwardAdmin('system'));
        } else if (role === 'public') {
          ch.on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'parking_spaces' },
            (payload: any) => {
              handleIncomingEvent({
                revision: Date.now(),
                timestamp: new Date().toISOString(),
                domain: 'space',
                action: String(payload?.eventType || 'updated'),
                entityId: payload?.new?.id,
                spaceId: payload?.new?.id,
                isPublic: true,
              });
            }
          );
        }
        rtChannel = ch.subscribe();
      } catch {
        // Non-blocking fallback
      }
    };

    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    if (role === 'public') {
      // Defer WebSocket setup on anonymous public pages until after initial paint/idle
      idleTimer = setTimeout(() => {
        void connectSupabaseRealtime();
      }, 1500);
    } else {
      void connectSupabaseRealtime();
    }

    return () => {
      disposed = true;
      if (idleTimer) clearTimeout(idleTimer);
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      releaseSse();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(deltaInterval);
      removeRealtimeChannelSafely(supabaseClientRef, rtChannel);
    };
  }, [userId, role, autoRefreshRouter, router]);
}
