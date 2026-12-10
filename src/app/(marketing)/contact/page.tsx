import type { Metadata } from 'next';
import {
  Mail,
  Phone,
  MapPin,
  ShieldCheck,
  Building2,
  AlertCircle,
} from 'lucide-react';
import { getServerSession } from '@/lib/auth/session';
import { hasVerifiedSession } from '@/lib/auth/rbac';
import { legalRepository } from '@/lib/legal/legal-repository';
import { formatBusinessConfigSummary } from '@/lib/legal/default-documents';
import { ContactFormClient } from '@/components/legal/contact-form-client';
import { ContactCategory } from '@/types/database';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Contact Us & Grievance Redressal | ParkBnB',
  description:
    'Contact ParkBnB for booking support, parking owner onboarding, Razorpay payment & refund queries, privacy & data deletion requests, or formal grievances.',
  alternates: { canonical: '/contact' },
  robots: { index: true, follow: true },
};

const VALID_CATEGORIES = new Set<ContactCategory>([
  'booking_support',
  'owner_support',
  'payment_refund',
  'privacy_deletion',
  'complaint_grievance',
  'general',
]);

export default async function ContactPage({
  searchParams,
}: {
  searchParams: Promise<{ category?: string }>;
}) {
  const params = await searchParams;
  const rawCat = params?.category as ContactCategory | undefined;
  const defaultCategory: ContactCategory =
    rawCat && VALID_CATEGORIES.has(rawCat) ? rawCat : 'booking_support';

  const [settings, doc, session] = await Promise.all([
    legalRepository.getBusinessSettings(),
    legalRepository.getPublishedDocument('contact'),
    getServerSession(),
  ]);

  const cfg = formatBusinessConfigSummary(settings);
  const isAuth = hasVerifiedSession(session);

  return (
    <div className="flex flex-col pb-24 md:pb-16">
      <section className="hero-architectural-bg border-b border-border py-10 sm:py-14 px-4 sm:px-6 lg:px-8">
        <div className="max-w-6xl mx-auto space-y-3">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white border border-primary/20 shadow-xs text-primary text-xs font-bold uppercase tracking-wider">
            <ShieldCheck className="w-3.5 h-3.5 text-accent" />
            <span>Verified Support &amp; Grievance Desk • {doc.version}</span>
          </div>
          <h1 className="text-3xl sm:text-4xl font-extrabold text-foreground tracking-tight">
            {doc.title}
          </h1>
          <p className="text-sm text-muted-foreground max-w-2xl leading-relaxed">
            {doc.summary ||
              'Reach our booking, parking owner, payment/refund, privacy, or grievance teams securely.'}
          </p>
        </div>
      </section>

      <div className="max-w-6xl mx-auto w-full px-4 sm:px-6 lg:px-8 pt-8 sm:pt-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="lg:col-span-7">
          <ContactFormClient
            defaultCategory={defaultCategory}
            defaultName={isAuth ? session.profile?.full_name || '' : ''}
            defaultEmail={isAuth ? session.profile?.email || '' : ''}
          />
        </div>

        <aside className="lg:col-span-5 space-y-5">
          {/* Verified Operator Contact Details */}
          <div className="bg-surface rounded-card border border-border p-6 shadow-xs space-y-4 text-xs">
            <h2 className="text-sm font-bold text-foreground flex items-center gap-2 border-b border-border pb-2.5">
              <Building2 className="w-4 h-4 text-primary" />
              <span>Verified Operator &amp; Support Details</span>
            </h2>

            <div className="space-y-3">
              <div>
                <span className="text-[11px] font-semibold text-muted-foreground block">
                  Platform / Legal Entity
                </span>
                <span className="font-bold text-foreground">{cfg.entityName}</span>
              </div>

              <div className="flex items-start gap-2.5">
                <Mail className="w-4 h-4 text-primary mt-0.5 shrink-0" />
                <div>
                  <span className="text-[11px] font-semibold text-muted-foreground block">
                    Support Email
                  </span>
                  <span className="font-mono text-foreground">{cfg.supportEmail}</span>
                </div>
              </div>

              <div className="flex items-start gap-2.5">
                <Phone className="w-4 h-4 text-primary mt-0.5 shrink-0" />
                <div>
                  <span className="text-[11px] font-semibold text-muted-foreground block">
                    Support Phone
                  </span>
                  <span className="font-mono text-foreground">{cfg.supportPhone}</span>
                </div>
              </div>

              <div className="flex items-start gap-2.5">
                <MapPin className="w-4 h-4 text-primary mt-0.5 shrink-0" />
                <div>
                  <span className="text-[11px] font-semibold text-muted-foreground block">
                    Registered Business Address
                  </span>
                  <span className="text-foreground">{cfg.registeredAddress}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Grievance Officer Details */}
          <div className="bg-surface rounded-card border border-border p-6 shadow-xs space-y-3 text-xs">
            <h2 className="text-sm font-bold text-foreground border-b border-border pb-2">
              Grievance &amp; Privacy Officer
            </h2>
            <div className="space-y-2 text-muted-foreground">
              <div>
                <strong className="text-foreground">Name:</strong> {cfg.grievanceName}
              </div>
              <div>
                <strong className="text-foreground">Designation:</strong> {cfg.grievanceDesignation}
              </div>
              <div>
                <strong className="text-foreground">Email:</strong>{' '}
                <span className="font-mono">{cfg.grievanceEmail}</span>
              </div>
              <div>
                <strong className="text-foreground">Phone:</strong>{' '}
                <span className="font-mono">{cfg.grievancePhone}</span>
              </div>
              <div>
                <strong className="text-foreground">Address:</strong> {cfg.grievanceAddress}
              </div>
            </div>

            {(!settings.legal_entity_name || !settings.grievance_officer_email) && (
              <div className="p-3 rounded-control bg-amber-50 border border-amber-200 text-amber-950 flex items-start gap-2 text-[11px]">
                <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <span>
                  Fields marked pending/not configured are managed in Admin → Legal &amp; Compliance
                  so unverified details are never published.
                </span>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
