'use client';

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Home, Search, Calendar, Bell, User } from 'lucide-react';
import { subscribePortalRealtimeEvents } from '@/lib/realtime/use-portal-sync';

interface CustomerBottomNavProps {
  unreadAlertsCount?: number;
  isAuthenticated?: boolean;
}

export function CustomerBottomNav({
  unreadAlertsCount = 0,
  isAuthenticated = false,
}: CustomerBottomNavProps) {
  const pathname = usePathname();
  const [unreadCount, setUnreadCount] = useState(unreadAlertsCount);
  const [pendingHref, setPendingHref] = useState<string | null>(null);

  useEffect(() => {
    setUnreadCount(unreadAlertsCount);
  }, [unreadAlertsCount]);

  useEffect(() => {
    setPendingHref(null);
  }, [pathname]);

  const syncUnreadCount = useCallback(async () => {
    if (!isAuthenticated) return;
    try {
      const res = await fetch('/api/notifications?limit=1', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data.success && typeof data.unreadCount === 'number') {
        setUnreadCount(data.unreadCount);
      }
    } catch {
      // Non-blocking on slow networks
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated) return;
    return subscribePortalRealtimeEvents(() => {
      void syncUnreadCount();
    }, ['notification', 'booking']);
  }, [isAuthenticated, syncUnreadCount]);

  const tabs = [
    {
      label: isAuthenticated ? 'Overview' : 'Home',
      href: isAuthenticated ? '/account' : '/',
      icon: Home,
      isActive: isAuthenticated ? pathname === '/account' : pathname === '/' || pathname === '/how-it-works',
    },
    {
      label: 'Search',
      href: '/search',
      icon: Search,
      isActive: pathname.startsWith('/search') || pathname.startsWith('/parking'),
    },
    {
      label: 'Passes',
      href: '/account/bookings',
      icon: Calendar,
      isActive: pathname.startsWith('/account/bookings'),
    },
    {
      label: 'Alerts',
      href: '/account/notifications',
      icon: Bell,
      isActive: pathname === '/account/notifications',
      badge: unreadCount > 0 ? unreadCount : undefined,
    },
    {
      label: 'Profile',
      href: '/account/profile',
      icon: User,
      isActive:
        pathname.startsWith('/account/profile') ||
        pathname.startsWith('/account/vehicles') ||
        pathname.startsWith('/account/payments') ||
        pathname.startsWith('/account/support'),
    },
  ];

  return (
    <nav
      aria-label="Mobile Bottom Navigation"
      className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-sm border-t border-border shadow-[0_-4px_14px_rgba(0,0,0,0.05)] pb-[max(0.35rem,env(safe-area-inset-bottom))] mobile-gpu-bar"
    >
      <div className="grid grid-cols-5 h-14 max-w-lg mx-auto px-1 items-center">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = tab.isActive || pendingHref === tab.href;
          const isPending = pendingHref === tab.href && !tab.isActive;
          return (
            <Link
              key={tab.label}
              href={tab.href}
              onClick={() => {
                if (!tab.isActive) setPendingHref(tab.href);
              }}
              className={`flex flex-col items-center justify-center h-full w-full relative transition-transform duration-100 active:scale-95 touch-target ${
                active ? 'text-primary font-bold' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <div className="relative">
                <Icon
                  className={`w-5 h-5 transition-transform duration-150 ${
                    isPending
                      ? 'animate-pulse scale-105 stroke-[2.3]'
                      : active
                        ? 'scale-110 stroke-[2.2]'
                        : 'stroke-[1.7]'
                  }`}
                />
                {tab.badge && (
                  <span className="absolute -top-1 -right-2 min-w-4 h-4 px-1 rounded-full bg-accent text-white font-mono text-[9px] font-black flex items-center justify-center leading-none ring-2 ring-white">
                    {tab.badge > 9 ? '9+' : tab.badge}
                  </span>
                )}
              </div>
              <span className={`text-[10px] tracking-tight mt-0.5 leading-none ${active ? 'font-black' : 'font-medium'}`}>
                {tab.label}
              </span>
              {active && <span className="w-1 h-1 rounded-full bg-primary mt-0.5" />}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
