'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import {
  acquireSharedPortalEventSource,
  isSharedSseOpen,
  subscribePortalRealtimeEvents,
} from '@/lib/realtime/use-portal-sync';
import { MaintenanceScreen } from './maintenance-screen';

export function MaintenanceGuard({
  initialEnabled,
  supportHotline,
  supportEmail,
  portalType,
  children,
}: {
  initialEnabled: boolean;
  supportHotline: string;
  supportEmail: string;
  portalType: 'customer' | 'host' | 'public';
  children: React.ReactNode;
}) {
  const [maintenanceActive, setMaintenanceActive] = useState(initialEnabled);
  const maintenanceActiveRef = useRef(initialEnabled);
  const checkInFlightRef = useRef(false);
  const [contacts, setContacts] = useState({ supportHotline, supportEmail });

  useEffect(() => {
    maintenanceActiveRef.current = initialEnabled;
    setMaintenanceActive(initialEnabled);
  }, [initialEnabled]);

  const applyMaintenanceFlag = useCallback((next: boolean) => {
    const prev = maintenanceActiveRef.current;
    if (prev === next) return;
    maintenanceActiveRef.current = next;
    if (next) {
      // Lock UI immediately in-place with zero router.refresh() to prevent blank white RSC transition glitches
      setMaintenanceActive(true);
    } else {
      setMaintenanceActive(false);
      window.location.reload();
    }
  }, []);

  const checkLiveStatus = useCallback(async () => {
    if (checkInFlightRef.current) return;
    checkInFlightRef.current = true;
    try {
      const res = await fetch('/api/maintenance/status', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (typeof data.maintenanceMode === 'boolean') {
        applyMaintenanceFlag(data.maintenanceMode);
      }
      if (data.supportHotline || data.supportEmail) {
        const nextHotline = data.supportHotline || supportHotline;
        const nextEmail = data.supportEmail || supportEmail;
        setContacts((prev) =>
          prev.supportHotline === nextHotline && prev.supportEmail === nextEmail
            ? prev
            : { supportHotline: nextHotline, supportEmail: nextEmail }
        );
      }
    } catch {
      // Ignore transient offline errors
    } finally {
      checkInFlightRef.current = false;
    }
  }, [applyMaintenanceFlag, supportHotline, supportEmail]);

  useEffect(() => {
    // 1. Instant SSE / Supabase Realtime listener
    const unsub = subscribePortalRealtimeEvents((evt) => {
      if (evt.domain === 'system' && typeof evt.patch?.emergencyMaintenanceMode === 'boolean') {
        applyMaintenanceFlag(evt.patch.emergencyMaintenanceMode);
        if (evt.patch.supportHotline || evt.patch.supportEmail) {
          setContacts({
            supportHotline: String(evt.patch.supportHotline || supportHotline),
            supportEmail: String(evt.patch.supportEmail || supportEmail),
          });
        }
      }
    }, ['system']);

    // 2. Ensure shared SSE connection is active across customer, host, and public tabs (singleton per tab)
    const releaseSse = acquireSharedPortalEventSource();

    // 3. Re-check immediately on focus, visibility, network restore, bfcache pageshow, and every 3.5s while visible
    const onCheck = () => {
      if (document.visibilityState === 'visible') {
        void checkLiveStatus();
      }
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        void checkLiveStatus();
      }
    };

    window.addEventListener('focus', onCheck);
    window.addEventListener('online', onCheck);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onCheck);

    // Fallback poll only when SSE isn't open (replaces unconditional 3.5s storm)
    const interval = setInterval(() => {
      if (
        !maintenanceActiveRef.current &&
        !isSharedSseOpen() &&
        document.visibilityState === 'visible'
      ) {
        void checkLiveStatus();
      }
    }, 60_000);

    return () => {
      unsub();
      releaseSse();
      window.removeEventListener('focus', onCheck);
      window.removeEventListener('online', onCheck);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onCheck);
      clearInterval(interval);
    };
  }, [applyMaintenanceFlag, checkLiveStatus, supportHotline, supportEmail]);

  if (maintenanceActive) {
    return (
      <MaintenanceScreen
        supportHotline={contacts.supportHotline}
        supportEmail={contacts.supportEmail}
        portalType={portalType}
        onRestored={() => {
          maintenanceActiveRef.current = false;
          setMaintenanceActive(false);
          window.location.reload();
        }}
      />
    );
  }

  return <>{children}</>;
}
