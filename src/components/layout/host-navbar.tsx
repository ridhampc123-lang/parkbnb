'use client';

import { useState, useRef, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Building,
  LayoutDashboard,
  PlusCircle,
  Calendar,
  DollarSign,
  Car,
  LogOut,
  Menu,
  X,
  Sparkles,
  Settings,
  LifeBuoy,
  Bell,
  MessageSquare,
  ChevronDown,
} from 'lucide-react';
import { logoutAction } from '@/server/actions/auth-actions';
import { NotificationBell } from '@/components/notifications/notification-bell';
import { PortalLiveSync } from '@/components/realtime/portal-live-sync';

interface HostNavbarProps {
  user: {
    id: string;
    fullName: string;
    email: string;
    role: string;
    verificationStatus?: string;
  };
}

export function HostNavbar({ user }: HostNavbarProps) {
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  const primaryLinks = [
    { href: '/host', label: 'Dashboard', icon: LayoutDashboard },
    { href: '/host/spaces', label: 'Spaces', icon: Building },
    { href: '/host/calendar', label: 'Calendar', icon: Calendar },
    { href: '/host/bookings', label: 'Manifest', icon: Car },
    { href: '/host/messages', label: 'Messages', icon: MessageSquare },
    { href: '/host/earnings', label: 'Earnings', icon: DollarSign },
  ];

  const secondaryLinks = [
    { href: '/host/reviews', label: 'Reviews', icon: Sparkles },
    { href: '/host/notifications', label: 'Alerts', icon: Bell },
    { href: '/host/settings', label: 'Settings', icon: Settings },
    { href: '/host/support', label: 'Support', icon: LifeBuoy },
  ];

  const allNavLinks = [...primaryLinks, ...secondaryLinks];
  const isSecondaryActive = secondaryLinks.some(
    (link) => pathname === link.href || (link.href !== '/host' && pathname?.startsWith(link.href))
  );

  useEffect(() => {
    setMoreMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    function handleOutsideClick(e: MouseEvent) {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key === 'Escape') setMoreMenuOpen(false);
    }
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [moreMenuOpen]);

  return (
    <header className="sticky top-0 z-50 bg-white/95 backdrop-blur-md border-b border-border shadow-xs transition-colors">
      <PortalLiveSync role="provider" userId={user.id} />
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16 gap-3">
          {/* Brand Logo */}
          <Link
            href="/host"
            className="flex items-center gap-2 font-bold text-lg text-primary tracking-tight shrink-0 whitespace-nowrap"
          >
            <div className="bg-primary text-white p-1.5 rounded-control flex items-center justify-center shadow-xs shrink-0">
              <Building className="w-4 h-4" />
            </div>
            <span className="font-extrabold text-foreground">
              Park<span className="text-accent">BnB</span>
            </span>
          </Link>

          {/* Center Navigation Links (Desktop) */}
          <nav className="hidden lg:flex items-center gap-0.5 xl:gap-1 min-w-0">
            {primaryLinks.map((link) => {
              const Icon = link.icon;
              const isActive =
                pathname === link.href || (link.href !== '/host' && pathname?.startsWith(link.href));
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-control text-xs font-semibold whitespace-nowrap shrink-0 transition-all ${
                    isActive
                      ? 'bg-primary-soft text-primary shadow-xs font-bold'
                      : 'text-muted-foreground hover:text-foreground hover:bg-surface-muted'
                  }`}
                >
                  <Icon className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-primary' : 'text-muted-foreground'}`} />
                  <span>{link.label}</span>
                </Link>
              );
            })}

            {/* More Menu for Secondary Host Links */}
            <div className="relative shrink-0" ref={moreMenuRef}>
              <button
                type="button"
                onClick={() => setMoreMenuOpen((prev) => !prev)}
                aria-expanded={moreMenuOpen}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-control text-xs font-semibold whitespace-nowrap transition-all ${
                  isSecondaryActive || moreMenuOpen
                    ? 'bg-primary-soft text-primary font-bold'
                    : 'text-muted-foreground hover:text-foreground hover:bg-surface-muted'
                }`}
              >
                <span>More</span>
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${moreMenuOpen ? 'rotate-180' : ''}`} />
              </button>

              {moreMenuOpen && (
                <div className="absolute right-0 mt-2 w-48 rounded-card bg-white border border-border shadow-lg py-1.5 z-50">
                  {secondaryLinks.map((link) => {
                    const Icon = link.icon;
                    const isActive =
                      pathname === link.href || (link.href !== '/host' && pathname?.startsWith(link.href));
                    return (
                      <Link
                        key={link.href}
                        href={link.href}
                        onClick={() => setMoreMenuOpen(false)}
                        className={`flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold transition-colors ${
                          isActive
                            ? 'bg-primary-soft text-primary font-bold'
                            : 'text-foreground hover:bg-surface-muted'
                        }`}
                      >
                        <Icon className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-primary' : 'text-muted-foreground'}`} />
                        <span>{link.label}</span>
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          </nav>

          {/* Right Action Menu */}
          <div className="hidden md:flex items-center gap-2 xl:gap-2.5 shrink-0">
            {/* Primary Action Button: List Space */}
            <Link
              href="/host/spaces/new"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-control bg-primary hover:bg-primary-hover text-white shadow-xs transition-colors whitespace-nowrap shrink-0"
            >
              <PlusCircle className="w-3.5 h-3.5 shrink-0" />
              <span>List Space</span>
            </Link>

            {user.id && (
              <div className="shrink-0">
                <NotificationBell userId={user.id} centerHref="/host/notifications" />
              </div>
            )}

            {/* Switch to Driver View CTA */}
            <Link
              href="/search"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-control border border-border text-foreground hover:bg-surface-muted transition-colors whitespace-nowrap shrink-0"
              title="Search and view the marketplace as a driver"
            >
              <Car className="w-3.5 h-3.5 text-primary shrink-0" />
              <span className="hidden xl:inline">Driver Search</span>
            </Link>

            {/* Host Profile Info */}
            <Link
              href="/host/settings"
              className="flex items-center gap-2 pl-2 border-l border-border hover:opacity-80 transition-opacity whitespace-nowrap shrink-0"
            >
              <div className="w-8 h-8 rounded-full bg-accent-soft text-accent font-bold text-xs flex items-center justify-center border border-accent/20 shrink-0">
                {user.fullName?.charAt(0)?.toUpperCase() || 'H'}
              </div>
              <div className="text-left text-xs leading-tight hidden xl:block">
                <div className="font-bold text-foreground truncate max-w-[110px]">{user.fullName}</div>
                <div className="text-[10px] text-muted-foreground truncate max-w-[110px]">Parking Host</div>
              </div>
            </Link>

            {/* Logout Action */}
            <form action={logoutAction} className="inline-flex items-center shrink-0">
              <button
                type="submit"
                title="Sign out of Host account"
                className="p-1.5 rounded-control text-muted-foreground hover:text-danger hover:bg-red-50 border border-transparent hover:border-red-100 transition-colors"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </form>
          </div>

          {/* Mobile Menu Button */}
          <div className="flex items-center gap-2 lg:hidden shrink-0">
            {user.id && (
              <NotificationBell userId={user.id} centerHref="/host/notifications" />
            )}
            <Link
              href="/host/spaces/new"
              className="p-1.5 rounded-control bg-primary text-white text-xs"
              title="Add Space"
            >
              <PlusCircle className="w-4 h-4" />
            </Link>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="p-1.5 rounded-control text-muted-foreground hover:text-foreground hover:bg-surface-muted"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Dropdown Menu */}
      {mobileMenuOpen && (
        <div className="lg:hidden border-t border-border bg-white px-4 pt-3 pb-5 space-y-3 shadow-lg">
          <div className="flex items-center gap-2.5 pb-2 border-b border-border">
            <div className="w-9 h-9 rounded-full bg-accent-soft text-accent font-bold text-sm flex items-center justify-center shrink-0">
              {user.fullName?.charAt(0)?.toUpperCase() || 'H'}
            </div>
            <div className="min-w-0">
              <div className="font-bold text-sm text-foreground truncate">{user.fullName}</div>
              <div className="text-xs text-muted-foreground truncate">{user.email}</div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1">
            {allNavLinks.map((link) => {
              const Icon = link.icon;
              const isActive =
                pathname === link.href || (link.href !== '/host' && pathname?.startsWith(link.href));
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className={`flex items-center gap-2 px-3 py-2 rounded-control text-xs font-semibold ${
                    isActive ? 'bg-primary-soft text-primary' : 'text-foreground hover:bg-surface-muted'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{link.label}</span>
                </Link>
              );
            })}
          </div>

          <div className="pt-2 border-t border-border flex items-center justify-between">
            <Link
              href="/search"
              onClick={() => setMobileMenuOpen(false)}
              className="text-xs font-semibold text-primary flex items-center gap-1"
            >
              <Car className="w-3.5 h-3.5" />
              <span>Switch to Driver Search</span>
            </Link>

            <form action={logoutAction}>
              <button
                type="submit"
                className="text-xs font-semibold text-danger hover:underline flex items-center gap-1 py-1"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            </form>
          </div>
        </div>
      )}
    </header>
  );
}
