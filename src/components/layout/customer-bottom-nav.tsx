'use client';

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Home, Search, Calendar, Bell, User, Zap, LogIn, UserPlus, ShieldCheck } from 'lucide-react';
import { subscribePortalRealtimeEvents } from '@/lib/realtime/use-portal-sync';
import { isStaffRole } from '@/lib/auth/rbac';

interface CustomerBottomNavProps {
  unreadAlertsCount?: number;
  isAuthenticated?: boolean;
  userRole?: string;
}

export function CustomerBottomNav({
  unreadAlertsCount = 0,
  isAuthenticated = false,
  userRole,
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

  const isStaff = isAuthenticated && isStaffRole(userRole);

  const tabs: Array<{
    label: string;
    href: string;
    icon: typeof Home;
    isActive: boolean;
    badge?: number;
  }> = !isAuthenticated
    ? [
        {
          label: 'Home',
          href: '/',
          icon: Home,
          isActive: pathname === '/' || pathname === '/how-it-works',
        },
        {
          label: 'Park Now',
          href: '/quick-book',
          icon: Zap,
          isActive: pathname.startsWith('/quick-book'),
        },
        {
          label: 'Search',
          href: '/search',
          icon: Search,
          isActive: pathname.startsWith('/search') || pathname.startsWith('/parking'),
        },
        {
          label: 'Sign In',
          href: '/login',
          icon: LogIn,
          isActive: pathname.startsWith('/login'),
        },
        {
          label: 'Register',
          href: '/register',
          icon: UserPlus,
          isActive: pathname.startsWith('/register'),
        },
      ]
    : isStaff
      ? [
          {
            label: 'Home',
            href: '/',
            icon: Home,
            isActive: pathname === '/',
          },
          {
            label: 'Park Now',
            href: '/quick-book',
            icon: Zap,
            isActive: pathname.startsWith('/quick-book'),
          },
          {
            label: 'Search',
            href: '/search',
            icon: Search,
            isActive: pathname.startsWith('/search') || pathname.startsWith('/parking'),
          },
          {
            label: 'Admin',
            href: '/admin',
            icon: ShieldCheck,
            isActive: pathname.startsWith('/admin'),
          },
        ]
      : [
          {
            label: 'Overview',
            href: '/account',
            icon: Home,
            isActive: pathname === '/account',
          },
          {
            label: 'Park Now',
            href: '/quick-book',
            icon: Zap,
            isActive: pathname.startsWith('/quick-book'),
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

  const gridColsClass = tabs.length === 4 ? 'grid-cols-4' : 'grid-cols-5';

  return (
    <nav
      aria-label="Mobile Bottom Navigation"
      className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-border shadow-[0_-6px_20px_rgba(15,23,42,0.08)] pb-[max(0.45rem,env(safe-area-inset-bottom))] pt-1.5 mobile-gpu-bar"
    >
      <div className={`grid ${gridColsClass} gap-1.5 h-14 max-w-lg mx-auto px-2 items-center`}>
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
              className={`flex flex-col items-center justify-center h-full w-full rounded-xl border px-1 transition-all duration-150 active:scale-95 touch-target ${
                active
                  ? 'bg-primary-soft text-primary border-primary/30 shadow-xs font-bold'
                  : 'bg-surface-muted/50 text-muted-foreground border-border/60 hover:text-foreground hover:bg-surface-muted active:bg-surface-muted'
              }`}
            >
              <div className="relative">
                <Icon
                  className={`w-4 h-4 transition-transform duration-150 ${
                    isPending
                      ? 'animate-pulse scale-105 stroke-[2.3]'
                      : active
                        ? 'scale-105 stroke-[2.3]'
                        : 'stroke-[1.8]'
                  }`}
                />
                {tab.badge && (
                  <span className="absolute -top-1.5 -right-2.5 min-w-4 h-4 px-1 rounded-full bg-accent text-white font-mono text-[9px] font-black flex items-center justify-center leading-none ring-2 ring-white">
                    {tab.badge > 9 ? '9+' : tab.badge}
                  </span>
                )}
              </div>
              <span className={`text-[10px] tracking-tight mt-1 leading-none ${active ? 'font-extrabold' : 'font-semibold'}`}>
                {tab.label}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
