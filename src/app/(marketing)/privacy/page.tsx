import { ShieldCheck, Lock, EyeOff, FileText, Scale } from 'lucide-react';

export default function PrivacyPage() {
  return (
    <div className="flex flex-col pb-24 md:pb-16">
      {/* Classic Architectural Hero */}
      <section className="hero-architectural-bg border-b border-border py-12 sm:py-16 px-4 sm:px-6 lg:px-8">
        <div className="max-w-4xl mx-auto space-y-3">
          <div className="animate-fade-up inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white border border-primary/20 shadow-xs text-primary text-xs font-bold uppercase tracking-wider">
            <ShieldCheck className="w-3.5 h-3.5 text-accent" />
            <span>DPDP Act 2023 Compliant</span>
          </div>
          <h1 className="animate-fade-up stagger-1 text-3xl sm:text-4xl font-extrabold text-foreground tracking-tight">
            Privacy Policy
          </h1>
          <p className="animate-fade-up stagger-2 text-xs sm:text-sm text-muted-foreground">
            Effective Date: November 2026 • Governing Digital Personal Data Protection (DPDP) Act &amp; Information Technology Act
          </p>
        </div>
      </section>

      <div className="max-w-4xl mx-auto w-full px-4 sm:px-6 lg:px-8 pt-10">
        <div className="bg-surface p-6 sm:p-8 rounded-card border border-border text-xs leading-relaxed space-y-6 text-foreground shadow-card">
          {/* Section 1 */}
          <div className="space-y-2">
            <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
              <FileText className="w-4 h-4 text-primary" />
              <span>1. Information We Collect &amp; Purpose Limitation</span>
            </h2>
            <p className="text-muted-foreground">
              We collect only personal information strictly necessary for parking marketplace matching: driver name, contact mobile phone number (verified via OTP), vehicle registration number, and host banking settlement details. Sensitive verification documents (society share certificates, allotment letters, property tax receipts) are stored in encrypted private vaults accessible strictly to verified operations personnel.
            </p>
          </div>

          {/* Section 2: Mutual Privacy Shield */}
          <div className="space-y-2 p-4 bg-primary-soft/45 border border-primary/20 rounded-control">
            <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
              <EyeOff className="w-4 h-4 text-primary" />
              <span>2. Mutual Privacy Shield: No Personal Contact Details Shared</span>
            </h2>
            <p className="text-muted-foreground">
              In compliance with DPDP data minimization mandates, <strong>ParkBnB never discloses personal contact details between drivers and space owners</strong>.
            </p>
            <ul className="text-muted-foreground space-y-1 list-disc pl-4 text-[11px] pt-1">
              <li><strong>Parking owners &amp; guards see only:</strong> A masked driver name (e.g. <code>Rahul S.</code>), an uncorrelatable Customer Privacy Reference (<code>PBN-REF-XXXX</code>), the authorized vehicle registration plate, and the assigned parking slot.</li>
              <li><strong>Drivers see only:</strong> The parking facility location, designated bay number, verified host verification badge, and security gate instructions. Direct personal telephone numbers and private residential unit doors are strictly withheld.</li>
            </ul>
          </div>

          {/* Section 3 */}
          <div className="space-y-2">
            <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
              <Lock className="w-4 h-4 text-primary" />
              <span>3. Payment Information Security &amp; PCI-DSS Compliance</span>
            </h2>
            <p className="text-muted-foreground">
              ParkBnB never stores credit/debit card numbers or UPI PINs. All financial payments are processed through RBI-licensed payment aggregators adhering to PCI-DSS Level 1 standards. Transactions are recorded in a double-entry cryptographic ledger to guarantee automated refunds upon timely cancellation.
            </p>
          </div>

          {/* Section 4: Emergency / Serious Incident Protocol */}
          <div className="space-y-2">
            <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
              <Scale className="w-4 h-4 text-primary" />
              <span>4. Lawful Information Provision in Serious Incidents</span>
            </h2>
            <p className="text-muted-foreground">
              To prevent harassment, extortion, or physical confrontations, ParkBnB does not distribute user contact information directly to private citizens in the event of an incident. Instead, in serious cases (property damage, vehicle theft, hit-and-run, or legal disputes):
            </p>
            <ul className="text-muted-foreground space-y-1 list-disc pl-4 text-[11px] pt-1">
              <li>ParkBnB maintains complete, unalterable digital forensic audit logs (verified vehicle plates, exact time-stamped gate entries, GPS coordinates, and payment hashes).</li>
              <li>We cooperate directly with police, registered legal authorities, and authorized motor insurance surveyors under Section 91 of the CrPC/BNSS and applicable Indian cyber laws.</li>
              <li>All disclosures are documented in our immutable audit trail to safeguard civil liberties and privacy rights.</li>
            </ul>
          </div>

          {/* Section 5: Statutory Rights */}
          <div className="space-y-2 pt-2 border-t border-border">
            <h2 className="text-sm font-bold text-foreground">5. Your DPDP Statutory Rights &amp; Data Deletion</h2>
            <p className="text-muted-foreground">
              Users retain statutory rights to review, rectify, or request erasure of their personal data. Account deletion requests can be initiated from your Profile Settings. Data anonymization is completed within statutory timelines while preserving mandatory financial records as required by Indian tax statutes.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
