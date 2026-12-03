import Link from 'next/link';
import {
  RefreshCcw,
  ShieldAlert,
  Clock,
  ArrowRight,
  CheckCircle2,
  FileText,
  Scale,
  LifeBuoy,
} from 'lucide-react';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';

export const dynamic = 'force-dynamic';

export default async function CancellationPolicyPage() {
  const activePolicy = await cancellationRepo.getActivePolicy('standard_parking');

  return (
    <div className="flex flex-col pb-24 md:pb-16">
      {/* Classic Architectural Hero */}
      <section className="hero-architectural-bg border-b border-border py-12 sm:py-16 px-4 sm:px-6 lg:px-8">
        <div className="max-w-4xl mx-auto space-y-3">
          <div className="animate-fade-up inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white border border-primary/20 shadow-xs text-primary text-xs font-bold uppercase tracking-wider">
            <RefreshCcw className="w-3.5 h-3.5 text-accent" />
            <span>Booking Protection &amp; Refund Rules • {activePolicy.policy_version}</span>
          </div>
          <h1 className="animate-fade-up stagger-1 text-3xl sm:text-4xl font-extrabold text-foreground tracking-tight">
            {activePolicy.name}
          </h1>
          <p className="animate-fade-up stagger-2 text-xs sm:text-sm text-muted-foreground">
            Policy Version: <strong className="font-mono text-foreground">{activePolicy.policy_version}</strong> •
            Effective From:{' '}
            {new Date(activePolicy.effective_from).toLocaleDateString('en-IN', {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
            })}{' '}
            • Governing Law: India (Consumer Protection Act, 2019 &amp; RBI/Razorpay Rules)
          </p>
        </div>
      </section>

      <div className="max-w-4xl mx-auto w-full px-4 sm:px-6 lg:px-8 pt-10 space-y-5 text-xs leading-relaxed">
        {/* Before-Booking Warning Summary */}
        <section className="bg-amber-50 border border-amber-300 text-amber-950 p-5 sm:p-6 rounded-card space-y-2 shadow-xs">
          <h2 className="text-sm font-extrabold flex items-center gap-2 text-amber-900">
            <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
            <span>Important Notice Before Booking</span>
          </h2>
          <p className="text-amber-900">
            Once your booking is confirmed, voluntary cancellation may not be permitted and your payment may be
            non-refundable under ParkBnB&apos;s published cancellation policy. Please verify your parking location,
            date, check-in/checkout times, duration, vehicle number, and total amount carefully before paying.
          </p>
        </section>

        {/* Core Policy Clauses */}
        <section className="card-elevated bg-surface p-6 rounded-card border border-border shadow-xs space-y-3 border-l-4 border-l-primary">
          <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
            <Clock className="w-4 h-4 text-primary" />
            <span>1. Voluntary Customer Cancellations &amp; Exceptional Review</span>
          </h2>
          <div className="text-muted-foreground space-y-2">
            <p>
              <strong className="text-foreground">Confirmed Bookings Are Protected Inventory:</strong> When you
              confirm a reservation, the parking owner reserves that bay exclusively for your vehicle. Customers cannot
              freely self-cancel confirmed bookings, and voluntary cancellations are generally non-refundable.
            </p>
            <p>
              <strong className="text-foreground">Exceptional Cancellation Requests:</strong> If you face a genuine
              emergency or unavoidable situation, you can open your booking pass and click{' '}
              <strong className="text-foreground">Request Cancellation / Contact Support</strong>. Submitting a
              request notifies our Operations team for manual review—it does not automatically cancel your booking or
              trigger an automatic refund.
            </p>
          </div>
        </section>

        <section className="card-elevated bg-surface p-6 rounded-card border border-border shadow-xs space-y-3 border-l-4 border-l-amber-500">
          <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-accent" />
            <span>2. Owner Unavailability, Gate Denial &amp; Platform Protection</span>
          </h2>
          <div className="text-muted-foreground space-y-2">
            <p>
              <strong className="text-foreground">Owner Cannot Provide Space:</strong> Parking owners cannot casually
              cancel confirmed bookings. If an owner reports the space unavailable or you are denied access upon
              arrival, our Operations team reviews the case and processes a{' '}
              <strong className="text-foreground">100% full refund</strong> to your original payment method.
            </p>
            <p>
              <strong className="text-foreground">Platform Issues &amp; Duplicate Payments:</strong> Confirmed
              platform-side failures, invalid listings, and verified duplicate payment captures are reconciled and
              refunded through Razorpay.
            </p>
          </div>
        </section>

        <section className="card-elevated bg-surface p-6 rounded-card border border-border shadow-xs space-y-3 border-l-4 border-l-emerald-600">
          <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
            <RefreshCcw className="w-4 h-4 text-emerald-600" />
            <span>3. Razorpay Refund Verification &amp; Settlement Timeline</span>
          </h2>
          <p className="text-muted-foreground">
            Approved refunds are initiated strictly through Razorpay&apos;s verified Refund API to your original UPI,
            card, or bank account. A refund is marked completed only after Razorpay confirms settlement (typically 5 to
            7 Indian banking business days). You can track live refund status in your{' '}
            <Link href="/account/payments" className="text-primary font-bold hover:underline">
              Payments &amp; Refunds
            </Link>{' '}
            portal.
          </p>
        </section>

        <section className="card-elevated bg-surface p-6 rounded-card border border-border shadow-xs space-y-3 border-l-4 border-l-indigo-600">
          <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
            <Scale className="w-4 h-4 text-indigo-600" />
            <span>4. Consumer Protection Compliance &amp; Official Policy Text</span>
          </h2>
          <p className="text-muted-foreground">{activePolicy.description}</p>
          <div className="p-4 bg-surface-muted rounded-control border border-border whitespace-pre-line text-[11px] text-foreground font-medium">
            {activePolicy.policy_content}
          </div>
        </section>

        <div className="pt-4 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-4">
            <Link href="/account/support" className="text-primary font-bold hover:underline inline-flex items-center gap-1">
              <LifeBuoy className="w-3.5 h-3.5" />
              <span>Contact ParkBnB Support</span>
            </Link>
            <Link href="/safety-and-trust" className="text-muted-foreground hover:text-foreground font-semibold inline-flex items-center gap-1">
              <FileText className="w-3.5 h-3.5" />
              <span>Safety &amp; Privacy</span>
            </Link>
          </div>
          <Link href="/search" className="text-primary font-bold hover:underline inline-flex items-center gap-1">
            <span>Find Parking</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      </div>
    </div>
  );
}
