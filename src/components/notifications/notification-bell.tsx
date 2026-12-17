'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import { Bell, CheckCheck, ExternalLink, Sparkles, X } from 'lucide-react';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import {
  createUniqueRealtimeChannel,
  removeRealtimeChannelSafely,
} from '@/lib/supabase/realtime-channel';
import { subscribePortalRealtimeEvents } from '@/lib/realtime/use-portal-sync';
import { NotificationRecord } from '@/types/database';

interface NotificationBellProps {
  userId: string;
  centerHref: string;
  variant?: 'light' | 'dark';
}

export function NotificationBell({
  userId,
  centerHref,
  variant = 'light',
}: NotificationBellProps) {
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [foregroundToast, setForegroundToast] = useState<{
    title: string;
    body: string;
    link: string;
  } | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const loadNotifications = useCallback(async () => {
    if (!userId) return;
    try {
      const res = await fetch('/api/notifications?limit=20&unreadOnly=true', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data.success) {
        setNotifications(data.notifications || []);
        setUnreadCount(Number(data.unreadCount || 0));
      }
    } catch {
      // Non-blocking background sync
    }
  }, [userId]);

  useEffect(() => {
    loadNotifications();
  }, [loadNotifications]);

  // Close dropdown on outside click / touch or Escape key
  useEffect(() => {
    const onOutside = (e: MouseEvent | TouchEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('touchstart', onOutside, { passive: true });
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('touchstart', onOutside);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // Supabase Realtime instant subscription for public.notifications
  useEffect(() => {
    if (!userId) return;
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;

    let channel: ReturnType<typeof createUniqueRealtimeChannel> | null = null;
    try {
      channel = createUniqueRealtimeChannel(supabase, `realtime-notifs-${userId}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'notifications',
            filter: `user_id=eq.${userId}`,
          },
          () => {
            loadNotifications();
          }
        )
        .subscribe();
    } catch {
      // Non-blocking: SSE + periodic refresh remain active
    }

    const { data: authListener } = supabase.auth.onAuthStateChange((event: string) => {
      if (event === 'SIGNED_OUT') {
        setNotifications([]);
        setUnreadCount(0);
        setOpen(false);
        removeRealtimeChannelSafely(supabase, channel);
        channel = null;
      }
    });

    return () => {
      authListener?.subscription?.unsubscribe();
      removeRealtimeChannelSafely(supabase, channel);
    };
  }, [userId, loadNotifications]);

  // Firebase Foreground Push listener while site is open (lazy-loaded only when permission granted)
  useEffect(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;

    let cancelled = false;
    let unsub: (() => void) | null = null;
    let toastTimer: ReturnType<typeof setTimeout> | null = null;

    import('@/lib/firebase/messaging')
      .then(({ subscribeForegroundPush }) =>
        subscribeForegroundPush((payload) => {
          if (cancelled) return;
          const title = payload.notification?.title || payload.data?.title || 'ParkBnB Alert';
          const body = payload.notification?.body || payload.data?.body || '';
          const link = payload.data?.link || centerHref;
          setForegroundToast({ title, body, link });
          loadNotifications();
          if (toastTimer) clearTimeout(toastTimer);
          toastTimer = setTimeout(() => {
            if (!cancelled) {
              setForegroundToast((cur) => (cur?.title === title ? null : cur));
            }
          }, 7000);
        })
      )
      .then((fn) => {
        if (cancelled) {
          if (typeof fn === 'function') fn();
        } else if (typeof fn === 'function') {
          unsub = fn;
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (toastTimer) clearTimeout(toastTimer);
      if (unsub) unsub();
    };
  }, [centerHref, loadNotifications]);

  // Instant SSE / cookie-auth realtime notification sync
  useEffect(() => {
    return subscribePortalRealtimeEvents(() => {
      void loadNotifications();
    }, ['notification']);
  }, [loadNotifications]);

  async function handleMarkRead(id: string) {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
    setUnreadCount((c) => Math.max(0, c - 1));
    await fetch('/api/notifications', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notificationId: id }),
    }).catch(() => {});
  }

  async function handleMarkAllRead() {
    setNotifications([]);
    setUnreadCount(0);
    await fetch('/api/notifications', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ markAll: true }),
    }).catch(() => {});
  }

  const buttonStyle =
    variant === 'dark'
      ? 'text-slate-300 hover:text-white hover:bg-slate-800 border-slate-700'
      : 'text-foreground hover:bg-surface-muted border-border';

  return (
    <>
      <div className="relative" ref={dropdownRef}>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-label="Open notifications"
          className={`relative p-2 rounded-control border transition-colors ${buttonStyle}`}
        >
          <Bell className="w-4 h-4" />
          {unreadCount > 0 && (
            <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-danger text-white text-[10px] font-bold flex items-center justify-center shadow-xs">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </button>

        {open && (
          <>
            <div
              className="fixed inset-0 bg-black/25 z-40 sm:hidden"
              onClick={() => setOpen(false)}
              aria-hidden="true"
            />
            <div className="fixed inset-x-3 top-16 sm:inset-x-auto sm:top-auto sm:absolute sm:right-0 sm:mt-2 w-auto sm:w-96 max-h-[calc(100dvh-5.5rem)] sm:max-h-[80vh] flex flex-col bg-surface border border-border rounded-card shadow-2xl z-50 overflow-hidden">
              <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-2 bg-surface-muted/40 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-xs font-extrabold text-foreground">Notifications</span>
                  {unreadCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-primary-soft text-primary text-[10px] font-bold whitespace-nowrap">
                      {unreadCount} unread
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {unreadCount > 0 && (
                    <button
                      type="button"
                      onClick={handleMarkAllRead}
                      className="text-[11px] font-semibold text-primary hover:underline flex items-center gap-1 whitespace-nowrap"
                    >
                      <CheckCheck className="w-3.5 h-3.5" />
                      <span>Mark all read</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="p-1 rounded-control text-muted-foreground hover:text-foreground sm:hidden"
                    aria-label="Close notifications"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="flex-1 min-h-0 sm:max-h-80 overflow-y-auto divide-y divide-border/70">
              {notifications.filter((n) => !n.is_read).length === 0 ? (
                <div className="p-6 text-center text-xs text-muted-foreground space-y-1">
                  <Bell className="w-6 h-6 mx-auto opacity-40" />
                  <p className="font-semibold text-foreground">All caught up!</p>
                  <p>New booking, checkout &amp; gate alerts appear here.</p>
                </div>
              ) : (
                notifications
                  .filter((n) => !n.is_read)
                  .map((n) => (
                  <Link
                    key={n.id}
                    href={n.link || centerHref}
                    onClick={() => {
                      if (!n.is_read) handleMarkRead(n.id);
                      setOpen(false);
                    }}
                    className={`block px-4 py-3 hover:bg-surface-muted/70 transition-colors ${
                      !n.is_read ? 'bg-primary-soft/25' : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-bold text-foreground leading-snug">
                        {n.title}
                      </span>
                      {!n.is_read && (
                        <span className="w-2 h-2 rounded-full bg-primary shrink-0 mt-1" />
                      )}
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-1 line-clamp-2 leading-relaxed">
                      {n.message}
                    </p>
                    <span className="text-[10px] text-muted-foreground block mt-1.5">
                      {new Date(n.created_at).toLocaleString('en-IN', {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </Link>
                ))
              )}
            </div>

            <Link
              href={centerHref}
              onClick={() => setOpen(false)}
              className="block px-4 py-2.5 text-center text-xs font-bold text-primary bg-surface-muted/50 hover:bg-primary-soft/60 border-t border-border transition-colors shrink-0"
            >
              Open Full Notification Centre &amp; Push Settings →
            </Link>
          </div>
          </>
        )}
      </div>

      {/* Live Foreground FCM Push Toast */}
      {foregroundToast && (
        <div className="fixed bottom-20 md:bottom-5 left-3 right-3 sm:left-auto sm:right-4 z-[60] sm:max-w-sm bg-surface border border-primary/40 shadow-2xl rounded-card p-4 animate-fade-up">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-control bg-primary-soft text-primary shrink-0">
              <Sparkles className="w-4 h-4 text-accent" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-xs font-extrabold text-foreground leading-snug">
                {foregroundToast.title}
              </div>
              {foregroundToast.body && (
                <p className="text-[11px] text-muted-foreground mt-1 line-clamp-2">
                  {foregroundToast.body}
                </p>
              )}
              <Link
                href={foregroundToast.link}
                onClick={() => setForegroundToast(null)}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-primary hover:underline mt-2"
              >
                <span>Open Details</span>
                <ExternalLink className="w-3 h-3" />
              </Link>
            </div>
            <button
              type="button"
              onClick={() => setForegroundToast(null)}
              className="p-1 text-muted-foreground hover:text-foreground"
              aria-label="Dismiss notification"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
