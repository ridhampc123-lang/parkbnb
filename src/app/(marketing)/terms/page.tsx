import { Scale, Building, ShieldCheck, Car } from 'lucide-react';

export default function TermsPage() {
  return (
    <div className="flex flex-col pb-24 md:pb-16">
      {/* Classic Architectural Hero */}
      <section className="hero-architectural-bg border-b border-border py-12 sm:py-16 px-4 sm:px-6 lg:px-8">
        <div className="max-w-4xl mx-auto space-y-3">
          <div className="animate-fade-up inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white border border-primary/20 shadow-xs text-primary text-xs font-bold uppercase tracking-wider">
            <Scale className="w-3.5 h-3.5 text-accent" />
            <span>Platform Governance</span>
          </div>
          <h1 className="animate-fade-up stagger-1 text-3xl sm:text-4xl font-extrabold text-foreground tracking-tight">
            Terms of Service
          </h1>
          <p className="animate-fade-up stagger-2 text-xs sm:text-sm text-muted-foreground">
            Effective Date: November 2026 • ParkBnB Technologies India Pvt Ltd
          </p>
        </div>
      </section>

      <div className="max-w-4xl mx-auto w-full px-4 sm:px-6 lg:px-8 pt-10 space-y-5 text-xs leading-relaxed">
        <section className="card-elevated bg-surface p-6 rounded-card border border-border shadow-xs space-y-2">
          <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-primary" />
            <span>1. Marketplace Intermediary Role</span>
          </h2>
          <p className="text-muted-foreground">
            ParkBnB acts strictly as a digital peer-to-peer matching marketplace under Section 79 of the Information Technology Act, 2000. ParkBnB does not own, lease, or take custody of parking spaces, nor does it operate as a bailee under Section 151 of the Indian Contract Act.
          </p>
        </section>

        <section className="card-elevated bg-surface p-6 rounded-card border border-border shadow-xs space-y-2">
          <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
            <Building className="w-4 h-4 text-primary" />
            <span>2. Host Warranties &amp; Society Compliance</span>
          </h2>
          <p className="text-muted-foreground">
            Every provider represents that they have the unencumbered legal right and any necessary society or commercial authorizations to allow temporary vehicular parking on the listed space. Providers agree to indemnify ParkBnB against any fines, society penalties, or claims arising from unauthorized subleasing.
          </p>
        </section>

        <section className="card-elevated bg-surface p-6 rounded-card border border-border shadow-xs space-y-2">
          <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
            <Car className="w-4 h-4 text-primary" />
            <span>3. Driver Obligations &amp; Vehicle Insurance</span>
          </h2>
          <p className="text-muted-foreground">
            Drivers must park only the vehicle registration number confirmed on the booking receipt, operate within the designated space boundaries, and vacate the premises prior to the reservation end time. Drivers are solely responsible for maintaining valid third-party motor vehicle insurance as mandated by the Motor Vehicles Act, 1988.
          </p>
        </section>
      </div>
    </div>
  );
}
