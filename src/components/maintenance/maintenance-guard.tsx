'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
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
  const router = useRouter();
  const [maintenanceActive, setMaintenanceActive] = useState(initialEnabled);
  const [contacts, setContacts] = useState({ supportHotline, supportEmail });

  useEffect(() => {
    setMaintenanceActive(initialEnabled);
  }, [initialEnabled]);

  const checkLiveStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/maintenance/status', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (typeof data.maintenanceMode === 'boolean') {
        setMaintenanceActive((prev) => {
          if (prev !== data.maintenanceMode) {
            router.refresh();
          }
          return data.maintenanceMode;
        });
      }
      if (data.supportHotline || data.supportEmail) {
        setContacts({
          supportHotline: data.supportHotline || supportHotline,
          supportEmail: data.supportEmail || supportEmail,
        });
      }
    } catch {
      // Ignore transient offline errors
    }
  }, [router, supportHotline, supportEmail]);

  useEffect(() => {
    // 1. Instant SSE / Supabase Realtime listener
    const unsub = subscribePortalRealtimeEvents((evt) => {
      if (evt.domain === 'system' && typeof evt.patch?.emergencyMaintenanceMode === 'boolean') {
        const next = evt.patch.emergencyMaintenanceMode;
        setMaintenanceActive((prev) => {
          if (prev !== next) {
            router.refresh();
          }
          return next;
        });
        if (evt.patch.supportHotline || evt.patch.supportEmail) {
          setContacts({
            supportHotline: String(evt.patch.supportHotline || supportHotline),
            supportEmail: String(evt.patch.supportEmail || supportEmail),
          });
        }
      }
    }, ['system']);

    // 2. Shared SSE connection for public pages (reuses singleton if already open)
    const releaseSse = portalType === 'public' ? acquireSharedPortalEventSource() : () => {};

    // 3. Re-check on focus, visibility, network restore, bfcache pageshow, and calm 60s fallback poll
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
    const interval = setInterval(() => {
      if (!isSharedSseOpen() && document.visibilityState === 'visible') {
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
  }, [checkLiveStatus, portalType, router, supportHotline, supportEmail]);

  if (maintenanceActive) {
    return (
      <MaintenanceScreen
        supportHotline={contacts.supportHotline}
        supportEmail={contacts.supportEmail}
        portalType={portalType}
        onRestored={() => {
          setMaintenanceActive(false);
          window.location.reload();
        }}
      />
    );
  }

  return <>{children}</>;
}
