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
                {tab.ping && (
                  <span className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-white animate-ping" />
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
