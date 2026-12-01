import Link from 'next/link';
import { cookies } from 'next/headers';
import { ShieldCheck, ArrowRight, CheckCircle2, Building } from 'lucide-react';
import { locationRepo } from '@/lib/location/location-repository';
import { HomeDiscoveryClient } from './home-discovery-client';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';

export default async function HomePage() {
  const cookieStore = await cookies();
  const preferredCityId = cookieStore.get('parkbnb_city_id')?.value;
  const preferredCityName = cookieStore.get('parkbnb_city_name')?.value;

  const { spaces: approvedSpaces, city } = await locationRepo.searchApprovedSpacesStrict({
    cityId: preferredCityId || undefined,
    cityName: preferredCityName || undefined,
    limit: 12,
  });

  return (
    <div className="flex flex-col min-h-screen pb-20 md:pb-0">
      <HomeDiscoveryClient
        initialSpaces={approvedSpaces}
        initialCityName={city?.name || preferredCityName || null}
      />

      {/* How It Works in 3 Simple Steps */}
      <section className="bg-surface-muted/60 py-16 px-4 sm:px-6 lg:px-8 border-y border-border">
        <div className="max-w-5xl mx-auto text-center space-y-12">
          <div>
            <span className="text-xs font-semibold text-primary uppercase tracking-wider">Simple & Transparent</span>
            <h2 className="text-2xl sm:text-3xl font-bold text-foreground mt-1">How ParkBnB works</h2>
            <p className="text-sm text-muted-foreground mt-2 max-w-xl mx-auto">
              From finding a spot near your meeting in Prahlad Nagar to parking seamlessly without gate disputes.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-8 text-left">
            <div className="bg-surface p-6 rounded-card border border-border shadow-sm space-y-3">
              <div className="w-10 h-10 rounded-full bg-primary-soft text-primary font-bold text-base flex items-center justify-center">
                1
              </div>
              <h3 className="text-base font-bold text-foreground">Find & Compare</h3>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Enter your destination and arrival hours. Browse real photos, verify vehicle compatibility (SUV, Sedan, EV), and check verified security features.
              </p>
            </div>

            <div className="bg-surface p-6 rounded-card border border-border shadow-sm space-y-3">
              <div className="w-10 h-10 rounded-full bg-accent-soft text-accent font-bold text-base flex items-center justify-center">
                2
              </div>
              <h3 className="text-base font-bold text-foreground">Hold & Pay Securely</h3>
              <p className="text-xs text-muted-foreground leading-relaxed">
                A 10-minute hold prevents double bookings. View an itemized price breakdown (base rate + GST) and pay via UPI, Card, or Net Banking.
              </p>
            </div>

            <div className="bg-surface p-6 rounded-card border border-border shadow-sm space-y-3">
              <div className="w-10 h-10 rounded-full bg-emerald-50 text-emerald-700 font-bold text-base flex items-center justify-center">
                3
              </div>
              <h3 className="text-base font-bold text-foreground">Arrive & Park</h3>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Instant confirmation provides precise gate directions, security guard clearance notes, and slot number. No cruising or street bargaining.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Provider Call to Action */}
      <section className="py-16 px-4 sm:px-6 lg:px-8 max-w-5xl mx-auto w-full">
        <div className="bg-primary text-white rounded-card p-8 sm:p-12 relative overflow-hidden flex flex-col md:flex-row items-center justify-between gap-8">
          <div className="space-y-4 max-w-xl">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 text-accent text-xs font-semibold uppercase tracking-wider">
              <Building className="w-3.5 h-3.5" />
              <span>For Property Owners & Commercial Operators</span>
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
              Turn unused parking capacity into predictable earnings.
            </h2>
            <p className="text-sm text-primary-soft leading-relaxed">
              Have an allotted society parking spot empty during office hours or commercial capacity after 7 PM? List with verified legal authority and earn directly into your bank account.
            </p>
            <div className="flex flex-wrap gap-4 pt-2">
              <Link
                href="/list-your-space"
                className="px-5 py-2.5 bg-accent hover:bg-amber-500 text-slate-900 font-bold text-sm rounded-control shadow transition-colors"
              >
                List Your Space
              </Link>
              <Link
                href="/safety-and-trust"
                className="px-5 py-2.5 bg-white/10 hover:bg-white/20 text-white font-medium text-sm rounded-control transition-colors"
              >
                Verification Criteria
              </Link>
            </div>
          </div>

          <div className="bg-white/10 p-6 rounded-card border border-white/20 text-xs space-y-3 max-w-xs w-full">
            <div className="font-bold text-sm text-accent">Host Protections</div>
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 mt-0.5 shrink-0" />
              <span>Verified customer identity & registered vehicle plates</span>
            </div>
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 mt-0.5 shrink-0" />
              <span>Set custom availability schedules & blockout dates</span>
            </div>
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 mt-0.5 shrink-0" />
              <span>Automated direct payouts to your Indian bank account</span>
            </div>
          </div>
        </div>
      </section>

      {/* Frequently Asked Questions */}
      <section className="py-16 px-4 sm:px-6 lg:px-8 max-w-4xl mx-auto w-full border-t border-border">
        <div className="text-center mb-10">
          <span className="text-xs font-semibold text-primary uppercase tracking-wider">Clear Answers</span>
          <h2 className="text-2xl sm:text-3xl font-bold text-foreground mt-1">Frequently asked questions</h2>
        </div>

        <div className="space-y-4">
          <div className="bg-surface p-5 rounded-card border border-border">
            <h3 className="text-sm font-bold text-foreground">Can I list any apartment or commercial parking slot?</h3>
            <p className="text-xs text-muted-foreground mt-2 leading-relaxed">
              No. In accordance with Indian Cooperative Housing Society regulations and local municipal association rules, providers must possess documented legal authority or society NOC before listing. Our Admin Operations team audits all property verification documents before a listing is approved.
            </p>
          </div>

          <div className="bg-surface p-5 rounded-card border border-border">
            <h3 className="text-sm font-bold text-foreground">What happens if another vehicle is parked in my reserved spot?</h3>
            <p className="text-xs text-muted-foreground mt-2 leading-relaxed">
              You can instantly trigger an access dispute directly from your active booking screen. Our operations team verifies the report with the host and immediately issues an alternative nearby spot or a 100% refund.
            </p>
          </div>

          <div className="bg-surface p-5 rounded-card border border-border">
            <h3 className="text-sm font-bold text-foreground">How does the 10-minute booking hold prevent double bookings?</h3>
            <p className="text-xs text-muted-foreground mt-2 leading-relaxed">
              When you begin checkout, our PostgreSQL booking engine reserves a temporary hold row and locks the time range. Other drivers attempting to reserve the same time slot are prevented from checking out until your hold expires or completes payment.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
