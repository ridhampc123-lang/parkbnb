'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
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

    const handleIncomingEvent = (evt: RealtimePortalEvent) => {
      if (disposed) return;
      if (evt.revision && evt.revision > revisionRef.current) {
        revisionRef.current = evt.revision;
      }
      dispatchPortalRealtimeEvent(evt);
      // Only force router.refresh for operational domains relevant to current view
      if (role !== 'public' || evt.domain === 'space' || evt.domain === 'booking' || evt.domain === 'system') {
        scheduleRouterRefresh();
      }
    };

    // Layer 1: Server-Sent Events (/api/realtime/stream)
    let eventSource: EventSource | null = null;
    try {
      eventSource = new EventSource('/api/realtime/stream', { withCredentials: true });
      eventSource.addEventListener('connected', (msg: MessageEvent) => {
        try {
          const parsed = JSON.parse(msg.data);
          if (typeof parsed.revision === 'number' && parsed.revision > revisionRef.current) {
            revisionRef.current = parsed.revision;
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
      eventSource.addEventListener('update', (msg: MessageEvent) => {
        try {
          const evt = JSON.parse(msg.data) as RealtimePortalEvent;
          handleIncomingEvent(evt);
        } catch {
          // Ignore malformed event payload
        }
      });
    } catch {
      // Fall back gracefully if EventSource unavailable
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
      const sseConnected = eventSource?.readyState === EventSource.OPEN;
      if (!sseConnected && document.visibilityState === 'visible') {
        void checkDeltaSync();
      }
    }, 30_000);

    // Layer 3: Supabase Realtime WebSockets (works across multi-container deployments when migrated)
    const supabase = getSupabaseBrowserClient();
    let rtChannel: any = null;
    if (supabase) {
      try {
        const ch = createUniqueRealtimeChannel(supabase, `portal-sync-${role}-${userId || 'public'}`);
        ch.on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'platform_settings', filter: 'id=eq.default' },
          (payload: any) => {
            const enabled = Boolean(payload?.new?.emergency_maintenance_mode);
            handleIncomingEvent({
              revision: Date.now(),
              timestamp: new Date().toISOString(),
              domain: 'system',
              action: enabled ? 'MAINTENANCE_ENABLED' : 'MAINTENANCE_DISABLED',
              isPublic: true,
              patch: {
                emergencyMaintenanceMode: enabled,
                supportHotline: payload?.new?.support_hotline,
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
            .on('postgres_changes', { event: '*', schema: 'public', table: 'provider_profiles' }, forwardAdmin('verification'));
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
    }

    return () => {
      disposed = true;
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      if (eventSource) eventSource.close();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(deltaInterval);
      removeRealtimeChannelSafely(supabase, rtChannel);
    };
  }, [userId, role, autoRefreshRouter, router]);
}
