'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LayoutDashboard, Building, Car, Calendar, DollarSign } from 'lucide-react';
import { subscribePortalRealtimeEvents } from '@/lib/realtime/use-portal-sync';

export function HostBottomNav() {
  const pathname = usePathname();
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  const [hasLiveBookingPing, setHasLiveBookingPing] = useState(false);

  useEffect(() => {
    setPendingHref(null);
    if (pathname.startsWith('/host/bookings')) {
      setHasLiveBookingPing(false);
    }
  }, [pathname]);

  useEffect(() => {
    return subscribePortalRealtimeEvents(() => {
      if (!pathname.startsWith('/host/bookings')) {
        setHasLiveBookingPing(true);
      }
    }, ['booking', 'cancellation']);
  }, [pathname]);

  const tabs = [
    {
      label: 'Overview',
      href: '/host',
      icon: LayoutDashboard,
      isActive: pathname === '/host',
    },
    {
      label: 'Spaces',
      href: '/host/spaces',
      icon: Building,
      isActive: pathname.startsWith('/host/spaces'),
    },
    {
      label: 'Manifest',
      href: '/host/bookings',
      icon: Car,
      isActive: pathname.startsWith('/host/bookings'),
      ping: hasLiveBookingPing,
    },
    {
      label: 'Calendar',
      href: '/host/calendar',
      icon: Calendar,
      isActive: pathname.startsWith('/host/calendar'),
    },
    {
      label: 'Earnings',
      href: '/host/earnings',
      icon: DollarSign,
      isActive: pathname.startsWith('/host/earnings') || pathname.startsWith('/host/settings'),
    },
  ];

  return (
    <nav
      aria-label="Host Mobile Bottom Navigation"
      className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-border shadow-[0_-6px_20px_rgba(15,23,42,0.08)] pb-[max(0.45rem,env(safe-area-inset-bottom))] pt-1.5 mobile-gpu-bar"
    >
      <div className="grid grid-cols-5 gap-1.5 h-14 max-w-lg mx-auto px-2 items-center">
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
                {tab.ping && (
                  <span className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-white animate-ping" />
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
