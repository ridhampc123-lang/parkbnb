'use client';

import { useState, useRef, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Car,
  Calendar,
  LifeBuoy,
  User,
  LogOut,
  Search,
  LayoutDashboard,
  Menu,
  X,
  CreditCard,
  Bell,
  Zap,
  MessageSquare,
  ChevronDown,
} from 'lucide-react';
import { logoutAction } from '@/server/actions/auth-actions';
import { NotificationBell } from '@/components/notifications/notification-bell';
import { PortalLiveSync } from '@/components/realtime/portal-live-sync';

interface UserNavbarProps {
  user: {
    id: string;
    fullName: string;
    email: string;
    role: string;
  };
}

export function UserNavbar({ user }: UserNavbarProps) {
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  const primaryLinks = [
    { href: '/account', label: 'Overview', icon: LayoutDashboard },
    { href: '/account/bookings', label: 'Bookings', icon: Calendar },
    { href: '/account/messages', label: 'Messages', icon: MessageSquare },
    { href: '/account/vehicles', label: 'Vehicles', icon: Car },
    { href: '/account/payments', label: 'Payments', icon: CreditCard },
  ];

  const secondaryLinks = [
    { href: '/account/notifications', label: 'Alerts', icon: Bell },
    { href: '/account/support', label: 'Support', icon: LifeBuoy },
    { href: '/account/profile', label: 'Profile', icon: User },
  ];

  const navLinks = [...primaryLinks, ...secondaryLinks];
  const isSecondaryActive = secondaryLinks.some(
    (link) => pathname === link.href || pathname?.startsWith(link.href)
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
      <PortalLiveSync role="customer" userId={user.id} />
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16 gap-3">
          {/* Brand Logo */}
          <Link href="/account" className="flex items-center gap-2 font-bold text-lg text-primary tracking-tight whitespace-nowrap shrink-0">
            <div className="bg-primary text-white p-1.5 rounded-control flex items-center justify-center shadow-xs shrink-0">
              <Car className="w-4 h-4" />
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
                pathname === link.href || (link.href !== '/account' && pathname?.startsWith(link.href));
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  className={`inline-flex items-center gap-1.5 px-2 xl:px-2.5 py-1.5 rounded-control text-xs font-semibold whitespace-nowrap shrink-0 transition-all ${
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

            {/* More Menu for Secondary Customer Links */}
            <div className="relative shrink-0" ref={moreMenuRef}>
              <button
                type="button"
                onClick={() => setMoreMenuOpen((prev) => !prev)}
                aria-expanded={moreMenuOpen}
                className={`inline-flex items-center gap-1 px-2 xl:px-2.5 py-1.5 rounded-control text-xs font-semibold whitespace-nowrap transition-all ${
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
                    const isActive = pathname === link.href || pathname?.startsWith(link.href);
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
          <div className="hidden md:flex items-center gap-2 shrink-0">
            <Link
              href="/quick-book"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-bold rounded-control bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 transition-colors whitespace-nowrap shrink-0"
            >
              <Zap className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              <span>Park Now</span>
            </Link>

            {/* Find Parking Search CTA */}
            <Link
              href="/search"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-control bg-primary hover:bg-primary-hover text-white shadow-xs transition-colors whitespace-nowrap shrink-0"
            >
              <Search className="w-3.5 h-3.5 shrink-0" />
              <span>Find Parking</span>
            </Link>

            {user.id && (
              <div className="shrink-0">
                <NotificationBell userId={user.id} centerHref="/account/notifications" />
              </div>
            )}

            {/* Switch to Host if provider */}
            {user.role === 'provider' && (
              <Link
                href="/host"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-control border border-border text-foreground hover:bg-surface-muted transition-colors whitespace-nowrap shrink-0"
                title="Switch to Host Portal"
              >
                <LayoutDashboard className="w-3.5 h-3.5 text-accent shrink-0" />
                <span className="hidden xl:inline">Host Portal</span>
              </Link>
            )}

            {/* User Profile Pill */}
            <Link href="/account/profile" className="flex items-center gap-2 pl-2 border-l border-border hover:opacity-80 transition-opacity whitespace-nowrap shrink-0">
              <div className="w-8 h-8 rounded-full bg-primary-soft text-primary font-bold text-xs flex items-center justify-center border border-primary/20 shrink-0">
                {user.fullName?.charAt(0) || 'U'}
              </div>
              <div className="text-left text-xs leading-tight hidden xl:block">
                <div className="font-bold text-foreground truncate max-w-[110px]">{user.fullName}</div>
                <div className="text-[10px] text-muted-foreground truncate max-w-[110px]">Verified Driver</div>
              </div>
            </Link>

            {/* Logout Action */}
            <form action={logoutAction} className="inline-flex items-center shrink-0">
              <button
                type="submit"
                title="Sign out of your account"
                className="p-1.5 rounded-control text-muted-foreground hover:text-danger hover:bg-red-50 border border-transparent hover:border-red-100 transition-colors"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </form>
          </div>

          {/* Mobile Menu Button */}
          <div className="flex items-center gap-2 lg:hidden shrink-0">
            {user.id && (
              <NotificationBell userId={user.id} centerHref="/account/notifications" />
            )}
            <Link
              href="/search"
              className="touch-target inline-flex items-center justify-center p-2 rounded-control bg-primary hover:bg-primary-hover text-white shadow-xs active:scale-95 transition-all"
              title="Find Parking"
              aria-label="Find Parking"
            >
              <Search className="w-4 h-4" />
            </Link>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={mobileMenuOpen}
              className="touch-target inline-flex items-center justify-center p-2 rounded-control border border-border bg-surface-muted/70 text-foreground hover:text-primary hover:bg-primary-soft hover:border-primary/30 active:scale-95 transition-all"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Dropdown Menu */}
      {mobileMenuOpen && (
        <div className="lg:hidden border-t border-border bg-gradient-to-b from-white to-background/80 px-4 pt-4 pb-6 space-y-4 shadow-xl max-h-[calc(100dvh-4rem)] overflow-y-auto">
          {/* User Profile Card */}
          <div className="flex items-center gap-3 p-3 rounded-card bg-surface-muted/70 border border-border">
            <div className="w-10 h-10 rounded-full bg-primary text-white font-bold text-sm flex items-center justify-center shadow-xs shrink-0">
              {user.fullName?.charAt(0)?.toUpperCase() || 'U'}
            </div>
            <div className="min-w-0 flex-1">
              <div className="font-bold text-sm text-foreground truncate">{user.fullName}</div>
              <div className="text-xs text-muted-foreground truncate">{user.email}</div>
            </div>
            <span className="px-2 py-0.5 rounded-full bg-primary-soft text-primary text-[10px] font-bold shrink-0">
              Driver
            </span>
          </div>

          {/* Primary Quick Action Buttons */}
          <div className="grid grid-cols-2 gap-2.5">
            <Link
              href="/quick-book"
              onClick={() => setMobileMenuOpen(false)}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-control bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-xs font-bold shadow-xs active:scale-[0.98] transition-all"
            >
              <Zap className="w-4 h-4 text-amber-600 shrink-0" />
              <span>Park Now</span>
            </Link>
            <Link
              href="/search"
              onClick={() => setMobileMenuOpen(false)}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-control bg-primary hover:bg-primary-hover text-white text-xs font-bold shadow-sm active:scale-[0.98] transition-all"
            >
              <Search className="w-4 h-4 shrink-0" />
              <span>Find Parking</span>
            </Link>
          </div>

          {/* Navigation Button Grid */}
          <div className="grid grid-cols-2 gap-2">
            {navLinks.map((link) => {
              const Icon = link.icon;
              const isActive =
                pathname === link.href || (link.href !== '/account' && pathname?.startsWith(link.href));
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className={`flex items-center gap-2.5 px-3 py-3 rounded-control border text-xs font-bold transition-all active:scale-[0.98] ${
                    isActive
                      ? 'bg-primary-soft text-primary border-primary/40 shadow-xs ring-1 ring-primary/15'
                      : 'bg-white text-foreground border-border hover:bg-surface-muted/70 hover:border-primary/25 shadow-xs'
                  }`}
                >
                  <div
                    className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                      isActive ? 'bg-primary text-white' : 'bg-surface-muted text-primary'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                  </div>
                  <span className="truncate">{link.label}</span>
                </Link>
              );
            })}
          </div>

          <div className="pt-3 border-t border-border space-y-2">
            {user.role === 'provider' && (
              <Link
                href="/host"
                onClick={() => setMobileMenuOpen(false)}
                className="w-full flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-control bg-accent-soft hover:bg-amber-100 border border-amber-200 text-xs font-bold text-amber-900 shadow-xs active:scale-[0.98] transition-all"
              >
                <LayoutDashboard className="w-4 h-4 text-accent" />
                <span>Switch to Host Portal</span>
              </Link>
            )}

            <form action={logoutAction}>
              <button
                type="submit"
                className="w-full flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-control bg-red-50/80 hover:bg-red-100/80 border border-red-200 text-xs font-bold text-danger active:scale-[0.98] transition-all"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
            </form>
          </div>
        </div>
      )}
    </header>
  );
}
