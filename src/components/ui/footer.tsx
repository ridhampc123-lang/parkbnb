import Link from 'next/link';
import { Car, MapPin, Shield } from 'lucide-react';

export function Footer({ operatorName }: { operatorName?: string | null }) {
  const copyrightEntity = operatorName?.trim() || 'ParkBnB';

  return (
    <footer className="bg-surface border-t border-border mt-auto">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-12">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-8">
          {/* Brand & Market */}
          <div className="space-y-3">
            <div className="flex items-center gap-2 font-bold text-xl text-primary">
              <div className="bg-primary text-white p-1.5 rounded-control">
                <Car className="w-4 h-4" />
              </div>
              <span>
                Park<span className="text-accent">BnB</span>
              </span>
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Peer-to-peer parking marketplace connecting drivers with residential and commercial
              parking spaces across India.
            </p>
            <div className="text-xs font-medium text-primary flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5" />
              <span>India Parking Network</span>
            </div>
          </div>

          {/* Marketplace */}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
              Marketplace
            </h3>
            <ul className="space-y-2 text-xs sm:text-sm">
              <li>
                <Link href="/search" className="text-foreground hover:text-primary">
                  Find Parking
                </Link>
              </li>
              <li>
                <Link href="/quick-book" className="text-foreground hover:text-primary">
                  Quick Book (Park Now)
                </Link>
              </li>
              <li>
                <Link href="/list-your-space" className="text-foreground hover:text-primary">
                  List Your Space
                </Link>
              </li>
              <li>
                <Link href="/how-it-works" className="text-foreground hover:text-primary">
                  How It Works
                </Link>
              </li>
              <li>
                <Link href="/safety-and-trust" className="text-foreground hover:text-primary">
                  Verification &amp; Safety
                </Link>
              </li>
            </ul>
          </div>

          {/* Company & Support */}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
              Platform &amp; Support
            </h3>
            <ul className="space-y-2 text-xs sm:text-sm">
              <li>
                <Link href="/about" className="text-foreground hover:text-primary">
                  About Us
                </Link>
              </li>
              <li>
                <Link href="/contact" className="text-foreground hover:text-primary">
                  Contact Us
                </Link>
              </li>
              <li>
                <Link href="/contact?category=complaint_grievance" className="text-foreground hover:text-primary">
                  Grievance Redressal
                </Link>
              </li>
              <li>
                <Link href="/search?city=Ahmedabad" className="text-foreground hover:text-primary">
                  Browse Active Cities
                </Link>
              </li>
            </ul>
          </div>

          {/* Legal & Privacy */}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
              Legal &amp; Privacy
            </h3>
            <ul className="space-y-2 text-xs sm:text-sm">
              <li>
                <Link href="/privacy-policy" className="text-foreground hover:text-primary">
                  Privacy Policy
                </Link>
              </li>
              <li>
                <Link href="/terms-and-conditions" className="text-foreground hover:text-primary">
                  Terms &amp; Conditions
                </Link>
              </li>
              <li>
                <Link href="/cancellation-refund" className="text-foreground hover:text-primary">
                  Cancellation &amp; Refund Policy
                </Link>
              </li>
              <li>
                <Link href="/data-deletion" className="text-foreground hover:text-primary">
                  Data Deletion Policy
                </Link>
              </li>
            </ul>
          </div>
        </div>

        <div className="border-t border-border mt-8 pt-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-muted-foreground">
          <p>© {new Date().getFullYear()} {copyrightEntity}. All rights reserved.</p>
          <p className="flex items-center gap-1">
            <Shield className="w-3.5 h-3.5 text-primary" /> Peer-to-Peer Parking Marketplace
          </p>
        </div>
      </div>
    </footer>
  );
}
