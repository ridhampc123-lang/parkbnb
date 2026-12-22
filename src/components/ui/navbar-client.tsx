'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Car,
  MapPin,
  User,
  LayoutDashboard,
  LogOut,
  PlusCircle,
  Menu,
  X,
  ShieldCheck,
  ChevronDown,
  ChevronRight,
  Sparkles,
  LogIn
} from 'lucide-react';
import { logoutAction } from '@/server/actions/auth-actions';
import { useLocationContext } from '@/components/location/location-provider';
import {
  getProfileDisplayName,
  getProfilePagePath,
  isStaffRole,
} from '@/lib/auth/rbac';

interface NavbarClientProps {
  session: {
    isAuthenticated: boolean;
    role?: string;
    profile?: {
      full_name?: string | null;
      email?: string | null;
    } | null;
  };
}

export function NavbarClient({ session }: NavbarClientProps) {
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { selectedCity, openModal } = useLocationContext();

  const cityLabel = selectedCity
    ? `${selectedCity.name}, ${selectedCity.stateName}`
    : 'Select City';

  const isVerifiedAuth = Boolean(session.isAuthenticated && session.profile);
  const isStaff = isVerifiedAuth && isStaffRole(session.role);
  const profileHref = getProfilePagePath(session.role);
  const profileLabel = getProfileDisplayName(
    session.profile?.full_name,
    session.profile?.email,
    session.role
  );

  const navLinkClass = (href: string, emphasize = false) => {
    const active = pathname === href || (href !== '/' && pathname?.startsWith(href));
    if (active) {
      return 'px-3 py-1.5 rounded-control bg-primary-soft text-primary font-bold transition-all duration-200 flex items-center gap-1.5';
    }
    if (emphasize) {
      return 'px-3 py-1.5 rounded-control text-primary hover:bg-primary-soft/60 font-semibold transition-all duration-200 flex items-center gap-1.5';
    }
    return 'px-3 py-1.5 rounded-control text-foreground hover:text-primary hover:bg-surface-muted/80 font-medium transition-all duration-200 flex items-center gap-1.5';
  };

  const authRedirectQuery =
    pathname && (pathname === '/quick-book' || pathname.startsWith('/parking/') || pathname.startsWith('/search'))
      ? `?redirect=${encodeURIComponent(pathname)}`
      : '';

  return (
    <header className="sticky top-0 z-50 bg-white/90 backdrop-blur-md border-b border-border/90 shadow-[0_1px_10px_rgba(15,23,42,0.03)] transition-all duration-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16 gap-2">
          {/* Logo + Active City Selector */}
          <div className="flex items-center gap-2.5 min-w-0">
            <Link href="/" className="group flex items-center gap-2 font-bold text-xl text-primary tracking-tight shrink-0">
              <div className="bg-primary group-hover:bg-primary-hover text-white p-2 rounded-control flex items-center justify-center shadow-xs transition-transform duration-200 group-hover:scale-105">
                <Car className="w-5 h-5" />
              </div>
              <span className="font-extrabold text-foreground">
                Park<span className="text-accent">BnB</span>
              </span>
            </Link>

            <button
              type="button"
              onClick={() => openModal()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-surface-muted hover:bg-primary-soft border border-border hover:border-primary/40 text-xs font-bold text-foreground hover:text-primary transition-all duration-200 active:scale-[0.98] truncate max-w-[175px] sm:max-w-[230px]"
              title="Change active parking city"
            >
              <MapPin className="w-3.5 h-3.5 text-primary shrink-0" />
              <span className="truncate">{cityLabel}</span>
              <ChevronDown className="w-3 h-3 text-muted-foreground shrink-0" />
            </button>
          </div>

          {/* Center Public Navigation */}
          <nav className="hidden md:flex items-center space-x-1 lg:space-x-2 text-sm">
            <Link href="/search" className={navLinkClass('/search', true)}>
              <MapPin className="w-4 h-4 text-primary" />
              <span>Find Parking</span>
            </Link>
            <Link href="/how-it-works" className={navLinkClass('/how-it-works')}>
              How It Works
            </Link>
            <Link href="/list-your-space" className={navLinkClass('/list-your-space', true)}>
              <PlusCircle className="w-4 h-4" />
              <span>List Your Space</span>
            </Link>
            <Link href="/safety-and-trust" className={navLinkClass('/safety-and-trust')}>
              Safety & Trust
            </Link>
          </nav>

          {/* Right Action Menu (Desktop) */}
          <div className="hidden md:flex items-center space-x-3">
            {isVerifiedAuth ? (
              <div className="flex items-center gap-3">
                {/* Admin Console Shortcut */}
                {isStaff && (
                  <Link
                    href="/admin"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-control bg-purple-50 text-purple-700 hover:bg-purple-100 border border-purple-200 transition-colors"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Admin Console</span>
                  </Link>
                )}

                {/* Provider portal shortcut if provider */}
                {session.role === 'provider' && (
                  <Link
                    href="/host"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-control bg-accent-soft text-accent hover:bg-amber-100 border border-amber-200 transition-colors"
                  >
                    <LayoutDashboard className="w-3.5 h-3.5" />
                    <span>Host Portal</span>
                  </Link>
                )}

                {/* Role-Safe Profile / Portal Shortcut */}
                <Link
                  href={profileHref}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-control border border-border hover:bg-surface-muted text-foreground transition-colors"
                >
                  <User className="w-3.5 h-3.5 text-muted-foreground" />
                  <span>{profileLabel}</span>
                </Link>

                <form action={logoutAction} className="inline-flex items-center">
                  <button
                    type="submit"
                    title="Sign Out"
                    className="p-1.5 text-muted-foreground hover:text-danger hover:bg-red-50 rounded-control transition-colors"
                  >
                    <LogOut className="w-4 h-4" />
                  </button>
                </form>
              </div>
            ) : (
              <div className="flex items-center space-x-2">
                <Link
                  href={`/login${authRedirectQuery}`}
                  className="text-xs font-semibold text-foreground hover:text-primary px-3 py-1.5 transition-colors"
                >
                  Sign In
                </Link>
                <Link
                  href={`/register${authRedirectQuery}`}
                  className="inline-flex items-center justify-center px-4 py-2 text-xs font-bold rounded-control text-white bg-primary hover:bg-primary-hover shadow-xs transition-colors"
                >
                  Get Started
                </Link>
              </div>
            )}
          </div>

          {/* Mobile Menu Button */}
          <div className="flex items-center gap-2 md:hidden">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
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
        <div className="md:hidden border-t border-border bg-gradient-to-b from-white to-background/80 px-4 pt-4 pb-6 space-y-4 shadow-xl max-h-[calc(100dvh-4rem)] overflow-y-auto">
          <div className="space-y-2.5">
            <Link
              href="/search"
              onClick={() => setMobileMenuOpen(false)}
              className={`group flex items-center justify-between gap-3 px-3.5 py-3 rounded-card border transition-all active:scale-[0.98] ${
                pathname === '/search' || pathname?.startsWith('/search')
                  ? 'bg-primary text-white border-primary shadow-md'
                  : 'bg-primary-soft/80 hover:bg-primary-soft text-primary border-primary/25 shadow-xs'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`w-9 h-9 rounded-control flex items-center justify-center shrink-0 ${
                    pathname === '/search' || pathname?.startsWith('/search')
                      ? 'bg-white/20 text-white'
                      : 'bg-primary text-white shadow-xs'
                  }`}
                >
                  <MapPin className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold leading-tight">Find Parking</div>
                  <div
                    className={`text-[11px] truncate ${
                      pathname === '/search' || pathname?.startsWith('/search')
                        ? 'text-white/85'
                        : 'text-primary/80'
                    }`}
                  >
                    Search verified spots nearby
                  </div>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 shrink-0 opacity-80 group-hover:translate-x-0.5 transition-transform" />
            </Link>

            <Link
              href="/list-your-space"
              onClick={() => setMobileMenuOpen(false)}
              className={`group flex items-center justify-between gap-3 px-3.5 py-3 rounded-card border transition-all active:scale-[0.98] ${
                pathname === '/list-your-space' || pathname?.startsWith('/list-your-space')
                  ? 'bg-primary-soft border-primary/40 text-primary shadow-xs'
                  : 'bg-accent-soft/70 hover:bg-accent-soft border-amber-200/90 text-foreground shadow-xs'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-control bg-accent text-white flex items-center justify-center shrink-0 shadow-xs">
                  <PlusCircle className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold leading-tight text-foreground">List Your Space</div>
                  <div className="text-[11px] text-muted-foreground truncate">
                    Earn extra income from your spot
                  </div>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 shrink-0 text-muted-foreground group-hover:translate-x-0.5 transition-transform" />
            </Link>

            <Link
              href="/how-it-works"
              onClick={() => setMobileMenuOpen(false)}
              className={`group flex items-center justify-between gap-3 px-3.5 py-3 rounded-card border transition-all active:scale-[0.98] ${
                pathname === '/how-it-works'
                  ? 'bg-primary-soft border-primary/40 text-primary shadow-xs'
                  : 'bg-white hover:bg-surface-muted/70 border-border text-foreground shadow-xs'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`w-9 h-9 rounded-control flex items-center justify-center shrink-0 ${
                    pathname === '/how-it-works'
                      ? 'bg-primary text-white'
                      : 'bg-surface-muted text-primary'
                  }`}
                >
                  <Sparkles className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold leading-tight">How It Works</div>
                  <div className="text-[11px] text-muted-foreground truncate">
                    Book & park in 3 simple steps
                  </div>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 shrink-0 text-muted-foreground group-hover:translate-x-0.5 transition-transform" />
            </Link>

            <Link
              href="/safety-and-trust"
              onClick={() => setMobileMenuOpen(false)}
              className={`group flex items-center justify-between gap-3 px-3.5 py-3 rounded-card border transition-all active:scale-[0.98] ${
                pathname === '/safety-and-trust'
                  ? 'bg-primary-soft border-primary/40 text-primary shadow-xs'
                  : 'bg-white hover:bg-surface-muted/70 border-border text-foreground shadow-xs'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`w-9 h-9 rounded-control flex items-center justify-center shrink-0 ${
                    pathname === '/safety-and-trust'
                      ? 'bg-primary text-white'
                      : 'bg-surface-muted text-primary'
                  }`}
                >
                  <ShieldCheck className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold leading-tight">Safety & Trust</div>
                  <div className="text-[11px] text-muted-foreground truncate">
                    Verified hosts & protected bookings
                  </div>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 shrink-0 text-muted-foreground group-hover:translate-x-0.5 transition-transform" />
            </Link>
          </div>

          <div className="pt-3 border-t border-border space-y-2.5">
            {isVerifiedAuth ? (
              <>
                {isStaff && (
                  <Link
                    href="/admin"
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-center justify-between gap-2 px-3.5 py-3 text-xs font-bold text-purple-800 bg-purple-50 hover:bg-purple-100/80 border border-purple-200 rounded-card shadow-xs active:scale-[0.98] transition-all"
                  >
                    <span className="flex items-center gap-2.5">
                      <ShieldCheck className="w-4 h-4 text-purple-700" />
                      <span>Admin Operations Console</span>
                    </span>
                    <ChevronRight className="w-4 h-4 text-purple-600" />
                  </Link>
                )}
                {session.role === 'provider' && (
                  <Link
                    href="/host"
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-center justify-between gap-2 px-3.5 py-3 text-xs font-bold text-amber-900 bg-accent-soft hover:bg-amber-100 border border-amber-200 rounded-card shadow-xs active:scale-[0.98] transition-all"
                  >
                    <span className="flex items-center gap-2.5">
                      <LayoutDashboard className="w-4 h-4 text-accent" />
                      <span>Host Portal</span>
                    </span>
                    <ChevronRight className="w-4 h-4 text-amber-700" />
                  </Link>
                )}
                <Link
                  href={profileHref}
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex items-center justify-between gap-2 px-3.5 py-3 text-xs font-bold text-foreground bg-white hover:bg-surface-muted border border-border rounded-card shadow-xs active:scale-[0.98] transition-all"
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <User className="w-4 h-4 text-primary shrink-0" />
                    <span className="truncate">
                      {isStaff
                        ? `Admin Profile (${profileLabel})`
                        : session.role === 'provider'
                          ? `Host Settings (${profileLabel})`
                          : `My Profile (${profileLabel})`}
                    </span>
                  </span>
                  <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
                </Link>
                <form action={logoutAction}>
                  <button
                    type="submit"
                    className="w-full flex items-center justify-center gap-2 px-3.5 py-3 text-xs font-bold text-danger bg-red-50/80 hover:bg-red-100/80 border border-red-200 rounded-card active:scale-[0.98] transition-all"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>Sign Out</span>
                  </button>
                </form>
              </>
            ) : (
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <Link
                  href={`/login${authRedirectQuery}`}
                  onClick={() => setMobileMenuOpen(false)}
                  className="w-full py-3 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-bold text-foreground bg-white border border-border rounded-control shadow-xs hover:bg-surface-muted active:scale-[0.98] transition-all"
                >
                  <LogIn className="w-4 h-4 text-primary" />
                  <span>Sign In</span>
                </Link>
                <Link
                  href={`/register${authRedirectQuery}`}
                  onClick={() => setMobileMenuOpen(false)}
                  className="w-full py-3 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-bold bg-primary hover:bg-primary-hover text-white rounded-control shadow-sm active:scale-[0.98] transition-all"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>Get Started</span>
                </Link>
              </div>
            )}
          </div>
        </div>
      )}
    </header>
  );
}

