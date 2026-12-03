import Link from 'next/link';
import { redirect } from 'next/navigation';
import {
  Building,
  FileCheck,
  CheckCircle2,
  ArrowRight,
  ShieldCheck,
  Wallet,
  CalendarClock,
} from 'lucide-react';
import { getPortalHomePath, getServerSession } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

export default async function ListYourSpacePage() {
  const session = await getServerSession();
  if (session.isAuthenticated && session.role === 'provider') {
    redirect('/host/spaces/new');
  }
  if (session.isAuthenticated && session.role === 'customer') {
    redirect(getPortalHomePath(session.role));
  }

  return (
    <div className="flex flex-col">
      {/* Classic Architectural Hero */}
      <section className="hero-architectural-bg border-b border-border py-14 sm:py-20 px-4 sm:px-6 lg:px-8">
        <div className="max-w-4xl mx-auto text-center space-y-5">
          <div className="animate-fade-up inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white border border-primary/20 shadow-xs text-primary text-xs font-bold uppercase tracking-wider">
            <Building className="w-3.5 h-3.5 text-accent" />
            <span>Host Onboarding</span>
          </div>

          <h1 className="animate-fade-up stagger-1 text-3xl sm:text-5xl font-extrabold text-foreground tracking-tight leading-tight">
            List Your Parking Space
          </h1>

          <p className="animate-fade-up stagger-2 text-muted-foreground text-sm sm:text-base max-w-2xl mx-auto leading-relaxed">
            Monetize legally usable parking capacity in residential apartment complexes, independent properties, and commercial precincts across India — with full control over hours and rates.
          </p>

          <div className="animate-fade-up stagger-3 flex flex-wrap items-center justify-center gap-3 pt-2">
            <Link
              href="/register?role=provider"
              className="inline-flex items-center gap-2 px-6 py-2.5 bg-primary hover:bg-primary-hover text-white text-xs sm:text-sm font-bold rounded-control shadow-sm transition-all duration-200 hover:-translate-y-0.5 active:scale-[0.98]"
            >
              <span>Register as Parking Host</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
            <Link
              href="/how-it-works"
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-surface hover:bg-surface-muted text-foreground border border-border text-xs sm:text-sm font-semibold rounded-control shadow-xs transition-colors"
            >
              <span>Watch Host Guides</span>
            </Link>
          </div>
        </div>
      </section>

      {/* Residential & Commercial Host Categories */}
      <section className="max-w-5xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-14 space-y-12">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="card-elevated bg-surface p-6 sm:p-7 rounded-card border border-border shadow-xs space-y-3">
            <div className="p-2.5 bg-primary-soft text-primary rounded-control w-fit border border-primary/15">
              <Building className="w-5 h-5" />
            </div>
            <h2 className="text-lg font-bold text-foreground">Residential Hosts</h2>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Allotted apartment parking slots empty during work hours? If your society bye-laws permit visitor parking with prior authorization, you can earn recurring income without disrupting neighbors.
            </p>
            <ul className="text-xs text-foreground space-y-2 pt-2">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>Society allotment or ownership proof verified</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>Control active days, hours &amp; maintenance blocks</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>Vehicle plates pre-cleared before gate arrival</span>
              </li>
            </ul>
          </div>

          <div className="card-elevated bg-surface p-6 sm:p-7 rounded-card border border-border shadow-xs space-y-3">
            <div className="p-2.5 bg-accent-soft text-accent rounded-control w-fit border border-amber-200">
              <FileCheck className="w-5 h-5" />
            </div>
            <h2 className="text-lg font-bold text-foreground">Commercial Operators</h2>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Commercial lots near IT corridors, metro stations, and business districts with excess weekday, evening, or weekend capacity can maximize occupancy with automated settlements.
            </p>
            <ul className="text-xs text-foreground space-y-2 pt-2">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>Multi-bay management &amp; instant schedule updates</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>EV charging &amp; height-clearance filtering</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>GST-compliant statements &amp; append-only ledger</span>
              </li>
            </ul>
          </div>
        </div>

        {/* 3 Pillar Host Benefits */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-surface-muted/70 p-5 rounded-card border border-border space-y-2">
            <ShieldCheck className="w-5 h-5 text-primary" />
            <h3 className="text-sm font-bold text-foreground">Privacy Shield Included</h3>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Your personal mobile number and unit number are never shared publicly with drivers.
            </p>
          </div>
          <div className="bg-surface-muted/70 p-5 rounded-card border border-border space-y-2">
            <CalendarClock className="w-5 h-5 text-primary" />
            <h3 className="text-sm font-bold text-foreground">Zero Overbooking</h3>
            <p className="text-xs text-muted-foreground leading-relaxed">
              PostgreSQL concurrency locks guarantee conflicting time windows cannot be booked.
            </p>
          </div>
          <div className="bg-surface-muted/70 p-5 rounded-card border border-border space-y-2">
            <Wallet className="w-5 h-5 text-primary" />
            <h3 className="text-sm font-bold text-foreground">Predictable Payouts</h3>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Verified sessions settle straight to your linked bank account or UPI handle.
            </p>
          </div>
        </div>

        {/* Bottom Dark Editorial CTA */}
        <div className="hero-dark-editorial text-white rounded-card p-8 sm:p-10 text-center space-y-4 shadow-card">
          <h3 className="text-xl sm:text-2xl font-extrabold">
            Ready to submit your listing for verification?
          </h3>
          <p className="text-xs sm:text-sm text-primary-soft/90 max-w-md mx-auto leading-relaxed">
            Creating a listing takes under 5 minutes. Our operations team verifies your property authority before making it live to drivers.
          </p>
          <div className="pt-2">
            <Link
              href="/register?role=provider"
              className="inline-flex items-center gap-2 px-6 py-2.5 bg-accent hover:bg-amber-500 text-slate-900 text-xs sm:text-sm font-bold rounded-control shadow transition-all duration-200 hover:-translate-y-0.5 active:scale-[0.98]"
            >
              <span>Register as Parking Host</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
