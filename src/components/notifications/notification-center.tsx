'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { PaginationControls, paginateItems } from '@/components/ui/pagination-controls';
import {
  Bell,
  BellRing,
  CheckCheck,
  CheckCircle2,
  AlertTriangle,
  ChevronRight,
  Smartphone,
  Trash2,
  Loader2,
  ShieldCheck,
  Clock,
  Sliders,
} from 'lucide-react';
import {
  NotificationDevice,
  NotificationPreferencesRecord,
  NotificationRecord,
} from '@/types/database';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import {
  createUniqueRealtimeChannel,
  removeRealtimeChannelSafely,
} from '@/lib/supabase/realtime-channel';
import { subscribePortalRealtimeEvents } from '@/lib/realtime/use-portal-sync';

interface NotificationCenterProps {
  userId: string;
  portalTitle: string;
  initialNotifications: NotificationRecord[];
  initialPreferences: NotificationPreferencesRecord;
  initialDevices: NotificationDevice[];
}

export function NotificationCenter({
  userId,
  portalTitle,
  initialNotifications,
  initialPreferences,
  initialDevices,
}: NotificationCenterProps) {
  const [notifications, setNotifications] = useState<NotificationRecord[]>(initialNotifications);
  const [preferences, setPreferences] = useState<NotificationPreferencesRecord>(initialPreferences);
  const [devices, setDevices] = useState<NotificationDevice[]>(initialDevices);
  const [filter, setFilter] = useState<'all' | 'unread' | 'booking' | 'checkout'>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);

  const [permissionState, setPermissionState] = useState<NotificationPermission | 'unsupported'>('default');
  const [pushLoading, setPushLoading] = useState(false);
  const [prefsSaving, setPrefsSaving] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const refreshAll = useCallback(async () => {
    try {
      const res = await fetch('/api/notifications?limit=80', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data.success) {
        setNotifications(data.notifications || []);
        if (data.preferences) setPreferences(data.preferences);
        if (data.devices) setDevices(data.devices);
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') {
      setPermissionState('unsupported');
    } else {
      setPermissionState(Notification.permission);
    }
  }, []);

  // Supabase Realtime instant inbox updates
  useEffect(() => {
    if (!userId) return;
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;

    let channel: ReturnType<typeof createUniqueRealtimeChannel> | null = null;
    try {
      channel = createUniqueRealtimeChannel(supabase, `notif-center-${userId}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'notifications',
            filter: `user_id=eq.${userId}`,
          },
          () => {
            refreshAll();
          }
        )
        .subscribe();
    } catch {
      // Non-blocking fallback
    }

    const { data: authListener } = supabase.auth.onAuthStateChange((event: string) => {
      if (event === 'SIGNED_OUT') {
        setNotifications([]);
        setDevices([]);
        removeRealtimeChannelSafely(supabase, channel);
        channel = null;
      }
    });

    return () => {
      authListener?.subscription?.unsubscribe();
      removeRealtimeChannelSafely(supabase, channel);
    };
  }, [userId, refreshAll]);

  // Instant SSE / cookie-auth realtime sync (parity with NotificationBell)
  useEffect(() => {
    if (!userId) return;
    return subscribePortalRealtimeEvents(
      (evt) => {
        if (!evt.userId || evt.userId === userId) {
          refreshAll();
        }
      },
      ['notification']
    );
  }, [userId, refreshAll]);

  // Foreground FCM push listener (lazily imports Firebase Messaging only when permission is already granted)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
    if (Notification.permission !== 'granted') return;

    let cancelled = false;
    let unsub: (() => void) | null = null;
    import('@/lib/firebase/messaging')
      .then(({ subscribeForegroundPush }) =>
        subscribeForegroundPush(() => {
          if (!cancelled) refreshAll();
        })
      )
      .then((fn) => {
        if (cancelled) {
          if (typeof fn === 'function') fn();
        } else {
          unsub = fn;
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (unsub) unsub();
    };
  }, [refreshAll]);

  const unreadCount = notifications.filter((n) => !n.is_read).length;

  const filtered = useMemo(
    () =>
      notifications.filter((n) => {
        const kind = n.notification_type || '';
        if (filter === 'unread') return !n.is_read;
        if (filter === 'checkout') {
          return (
            kind.includes('CHECKOUT') ||
            kind.includes('OVERDUE') ||
            kind.includes('OVERSTAY') ||
            kind.includes('DEPARTURE') ||
            kind.includes('EXTENSION') ||
            kind.includes('VACANT')
          );
        }
        if (filter === 'booking') {
          return kind.includes('BOOKING');
        }
        return true;
      }),
    [notifications, filter]
  );

  useEffect(() => {
    setPage(1);
  }, [filter]);

  const paginatedNotifications = useMemo(
    () => paginateItems(filtered, page, pageSize),
    [filtered, page, pageSize]
  );

  async function handleEnablePush() {
    setPushLoading(true);
    setBanner(null);
    try {
      const { enableBrowserPushNotifications } = await import('@/lib/firebase/messaging');
      const res = await enableBrowserPushNotifications({ promptIfDefault: true });

      if (typeof Notification !== 'undefined') {
        setPermissionState(Notification.permission);
      }

      if (res.ok) {
        setBanner({
          type: 'success',
          text: 'Firebase push notifications enabled & synced for this device.',
        });
        void refreshAll();
      } else {
        setBanner({
          type: 'error',
          text: res.message,
        });
      }
    } catch (err: any) {
      setBanner({
        type: 'error',
        text: err?.message || 'Unexpected error while enabling push notifications on this device.',
      });
    } finally {
      setPushLoading(false);
    }
  }

  async function handleRevokeDevice(deviceId: string) {
    const res = await fetch('/api/notifications/devices', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId }),
    });
    if (res.ok) {
      setDevices((prev) => prev.map((d) => (d.id === deviceId ? { ...d, is_active: false } : d)));
      setBanner({ type: 'success', text: 'Device push token revoked.' });
    }
  }

  async function handleTogglePreference(
    field: keyof Omit<NotificationPreferencesRecord, 'id' | 'user_id' | 'created_at' | 'updated_at'>,
    value: boolean
  ) {
    const next = { ...preferences, [field]: value };
    setPreferences(next);
    setPrefsSaving(true);

    if (field === 'push_enabled' && !value) {
      const { revokeCurrentBrowserPushToken } = await import('@/lib/firebase/messaging');
      await revokeCurrentBrowserPushToken();
    }

    await fetch('/api/notifications/preferences', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [field]: value }),
    }).catch(() => {});

    setPrefsSaving(false);
    refreshAll();
  }

  async function handleMarkRead(id: string) {
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, is_read: true, read_at: new Date().toISOString() } : n))
    );
    await fetch('/api/notifications', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notificationId: id }),
    }).catch(() => {});
  }

  async function handleMarkAllRead() {
    const nowIso = new Date().toISOString();
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true, read_at: nowIso })));
    await fetch('/api/notifications', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ markAll: true }),
    }).catch(() => {});
  }

  const activeDevices = devices.filter((d) => d.is_active);

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-foreground tracking-tight">
            {portalTitle} Notification Centre
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-1">
            Real-time in-app alerts via Supabase Realtime &amp; background Firebase Cloud Messaging (FCM) push notifications.
          </p>
        </div>

        {unreadCount > 0 && (
          <button
            type="button"
            onClick={handleMarkAllRead}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-control bg-primary hover:bg-primary-hover text-white text-xs font-bold shadow-xs transition-colors self-start"
          >
            <CheckCheck className="w-4 h-4" />
            <span>Mark All Read ({unreadCount})</span>
          </button>
        )}
      </div>

      {banner && (
        <div
          className={`p-3.5 rounded-control border text-xs flex items-center gap-2 ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          {banner.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Realtime Notification Feed (8 cols) */}
        <div className="lg:col-span-8 space-y-4">
          {/* Filters */}
          <div className="flex items-center gap-2 flex-wrap">
            {(
              [
                { id: 'all', label: `All (${notifications.length})` },
                { id: 'unread', label: `Unread (${unreadCount})` },
                { id: 'booking', label: 'Bookings' },
                { id: 'checkout', label: 'Checkout & Extensions' },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                className={`px-3 py-1.5 rounded-control text-xs font-bold transition-colors border ${
                  filter === f.id
                    ? 'bg-primary text-white border-primary shadow-xs'
                    : 'bg-surface border-border text-muted-foreground hover:text-foreground'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {/* Notification Cards */}
          {filtered.length === 0 ? (
            <div className="bg-surface rounded-card border border-border p-12 text-center space-y-2 shadow-xs">
              <Bell className="w-9 h-9 text-muted-foreground mx-auto opacity-45" />
              <h2 className="text-sm font-bold text-foreground">No alerts in this view</h2>
              <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                Instant alerts for bookings, checkout reminders, extensions, and occupancy updates appear here in real time.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {paginatedNotifications.items.map((item) => {
                const kind = item.notification_type || '';
                const isUrgent =
                  kind.includes('OVERDUE') ||
                  kind.includes('OVERSTAY') ||
                  kind.includes('DISPUTE');

                return (
                  <div
                    key={item.id}
                    className={`bg-surface rounded-card p-4 sm:p-5 border transition-all shadow-xs ${
                      !item.is_read
                        ? 'border-primary/40 bg-primary-soft/15'
                        : isUrgent
                          ? 'border-amber-300'
                          : 'border-border'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-1 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          {!item.is_read && (
                            <span className="w-2 h-2 rounded-full bg-primary shrink-0" />
                          )}
                          <h3 className="text-sm font-bold text-foreground">{item.title}</h3>
                          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-surface-muted border border-border text-muted-foreground">
                            {kind}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground leading-relaxed">
                          {item.message}
                        </p>
                        <div className="flex items-center gap-3 pt-1.5 text-[11px] text-muted-foreground">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {new Date(item.created_at).toLocaleString('en-IN', {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                          {!item.is_read && (
                            <button
                              type="button"
                              onClick={() => handleMarkRead(item.id)}
                              className="text-primary font-semibold hover:underline"
                            >
                              Mark as read
                            </button>
                          )}
                        </div>
                      </div>

                      {item.link && (
                        <Link
                          href={item.link}
                          onClick={() => {
                            if (!item.is_read) handleMarkRead(item.id);
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-control bg-primary-soft hover:bg-primary hover:text-white text-primary text-xs font-bold shrink-0 transition-colors"
                        >
                          <span>Open</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </Link>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <PaginationControls
            currentPage={paginatedNotifications.page}
            totalItems={paginatedNotifications.totalItems}
            pageSize={paginatedNotifications.pageSize}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
            itemLabel="notifications"
          />
        </div>

        {/* Right: Firebase Web Push + Preferences (4 cols) */}
        <div className="lg:col-span-4 space-y-4">
          {/* Firebase Push Registration */}
          <div className="bg-surface rounded-card border border-border p-5 space-y-4 shadow-xs">
            <div className="flex items-center gap-2">
              <div className="p-2 rounded-control bg-primary-soft text-primary">
                <BellRing className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-foreground">Firebase Push Alerts</h2>
                <p className="text-[11px] text-muted-foreground">
                  Receive OS alerts even when the website is closed.
                </p>
              </div>
            </div>

            <div className="p-3 rounded-control bg-surface-muted border border-border/70 text-xs flex items-center justify-between">
              <span className="font-semibold text-muted-foreground">Browser Permission:</span>
              <span
                className={`font-bold capitalize ${
                  permissionState === 'granted'
                    ? 'text-emerald-700'
                    : permissionState === 'denied'
                      ? 'text-danger'
                      : 'text-amber-700'
                }`}
              >
                {permissionState}
              </span>
            </div>

            {permissionState === 'denied' ? (
              <div className="p-3 rounded-control bg-rose-50 border border-rose-200 text-rose-900 text-[11px] leading-relaxed">
                Browser notifications are blocked for this site. Enable notifications in your browser&apos;s site permissions (lock icon in the address bar) and retry.
              </div>
            ) : (
              <button
                type="button"
                onClick={handleEnablePush}
                disabled={pushLoading || permissionState === 'unsupported'}
                className="w-full py-2.5 px-4 rounded-control bg-primary hover:bg-primary-hover text-white text-xs font-bold flex items-center justify-center gap-2 shadow-xs transition-colors disabled:opacity-50"
              >
                {pushLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <BellRing className="w-3.5 h-3.5" />
                )}
                <span>
                  {permissionState === 'granted'
                    ? 'Sync / Refresh This Device Token'
                    : 'Enable Push on This Device'}
                </span>
              </button>
            )}

            {banner && (
              <div
                className={`p-2.5 rounded-control border text-[11px] leading-snug ${
                  banner.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-rose-50 border-rose-200 text-rose-900'
                }`}
              >
                {banner.text}
              </div>
            )}

            {/* Registered Active Devices */}
            <div className="pt-2 border-t border-border/70 space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Registered Devices ({activeDevices.length})
              </div>
              {activeDevices.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">
                  No active push devices registered yet.
                </p>
              ) : (
                <div className="space-y-2">
                  {activeDevices.map((d) => (
                    <div
                      key={d.id}
                      className="flex items-center justify-between gap-2 p-2.5 rounded-control bg-surface-muted/70 border border-border text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Smartphone className="w-3.5 h-3.5 text-primary shrink-0" />
                        <div className="min-w-0">
                          <div className="font-semibold text-foreground truncate">
                            {d.device_name || d.platform.toUpperCase()}
                          </div>
                          <div className="text-[10px] text-muted-foreground">
                            {d.platform.toUpperCase()} • Active
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRevokeDevice(d.id)}
                        title="Revoke device token"
                        className="p-1 text-muted-foreground hover:text-danger transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Notification Channel & Event Preferences (Push & In-App ONLY) */}
          <div className="bg-surface rounded-card border border-border p-5 space-y-4 shadow-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
                <Sliders className="w-4 h-4 text-primary" />
                <span>Alert Preferences</span>
              </h2>
              {prefsSaving && <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />}
            </div>

            <div className="space-y-3 text-xs">
              {(
                [
                  {
                    key: 'in_app_enabled',
                    label: 'In-App Realtime Inbox',
                    desc: 'Live notification bell and inbox history updates',
                  },
                  {
                    key: 'push_enabled',
                    label: 'Firebase Push Notifications',
                    desc: 'Browser & mobile push alerts when backgrounded',
                  },
                  {
                    key: 'booking_alerts_enabled',
                    label: 'Booking & Cancellation Alerts',
                    desc: 'Confirmations, extensions & cancellation updates',
                  },
                  {
                    key: 'checkout_reminders_enabled',
                    label: '10-Min Checkout Reminders',
                    desc: 'Pre-checkout, checkout due & departure notices',
                  },
                  {
                    key: 'overstay_alerts_enabled',
                    label: 'Grace & Overdue Alerts',
                    desc: 'Urgent grace expiry & overdue occupancy alerts',
                  },
                ] as const
              ).map((opt) => (
                <label key={opt.key} className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(preferences[opt.key])}
                    onChange={(e) => handleTogglePreference(opt.key, e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded accent-primary"
                  />
                  <div>
                    <div className="font-semibold text-foreground">{opt.label}</div>
                    <div className="text-[11px] text-muted-foreground">{opt.desc}</div>
                  </div>
                </label>
              ))}
            </div>

            <div className="pt-2 border-t border-border/60 flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>Push payloads never contain phone numbers or private PII.</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
