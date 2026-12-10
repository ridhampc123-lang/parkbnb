import type { Metadata } from 'next';
import Link from 'next/link';
import { Car, Building2, ShieldCheck, Search, PlusCircle } from 'lucide-react';
import { legalRepository } from '@/lib/legal/legal-repository';
import { LegalDocumentView } from '@/components/legal/legal-document-view';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'About Us | ParkBnB',
  description:
    'Discover how ParkBnB connects drivers with residential and commercial parking owners across India through verified bookings and privacy-first architecture.',
  alternates: { canonical: '/about' },
  robots: { index: true, follow: true },
};

export default async function AboutPage() {
  const doc = await legalRepository.getPublishedDocument('about');

  return (
    <LegalDocumentView
      document={doc}
      badgeLabel="India Parking Marketplace"
      topBanner={
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-surface rounded-card border border-border p-5 space-y-2 shadow-xs">
            <div className="p-2 w-fit rounded-control bg-primary-soft text-primary">
              <Search className="w-4 h-4" />
            </div>
            <h2 className="text-sm font-bold text-foreground">Discover &amp; Compare</h2>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Search parking by city, locality, PIN code, or optional browser GPS proximity with
              transparent hourly/daily pricing and vehicle-type compatibility.
            </p>
          </div>

          <div className="bg-surface rounded-card border border-border p-5 space-y-2 shadow-xs">
            <div className="p-2 w-fit rounded-control bg-primary-soft text-primary">
              <Car className="w-4 h-4" />
            </div>
            <h2 className="text-sm font-bold text-foreground">Scheduled &amp; Quick Book</h2>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Reserve ahead or book immediately nearby using temporary concurrency holds,
              Razorpay payment verification, and digital passes.
            </p>
          </div>

          <div className="bg-surface rounded-card border border-border p-5 space-y-2 shadow-xs">
            <div className="p-2 w-fit rounded-control bg-primary-soft text-primary">
              <Building2 className="w-4 h-4" />
            </div>
            <h2 className="text-sm font-bold text-foreground">List Eligible Spaces</h2>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Owners with lawful property rights or society permissions can list unused bays,
              manage weekly hours/blocks, and track settlements.
            </p>
          </div>
        </div>
      }
      bottomSlot={
        <div className="flex flex-wrap items-center gap-3">
          <Link
            href="/search"
            className="px-4 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control inline-flex items-center gap-1.5"
          >
            <Search className="w-3.5 h-3.5" />
            <span>Find Parking</span>
          </Link>
          <Link
            href="/list-your-space"
            className="px-4 py-2 border border-border bg-surface-muted hover:bg-border/50 text-foreground text-xs font-bold rounded-control inline-flex items-center gap-1.5"
          >
            <PlusCircle className="w-3.5 h-3.5 text-primary" />
            <span>List Your Space</span>
          </Link>
          <Link
            href="/safety-and-trust"
            className="px-4 py-2 border border-border bg-surface-muted hover:bg-border/50 text-foreground text-xs font-semibold rounded-control inline-flex items-center gap-1.5"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
            <span>Safety &amp; Mutual Privacy</span>
          </Link>
        </div>
      }
    />
  );
}
