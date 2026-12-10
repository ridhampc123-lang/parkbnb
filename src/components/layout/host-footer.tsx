import Link from 'next/link';
import { Building, ShieldCheck, DollarSign } from 'lucide-react';

export function HostFooter() {
  return (
    <footer className="bg-surface border-t border-border mt-auto py-6">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col lg:flex-row items-center justify-between gap-4 text-xs text-muted-foreground">
          {/* Left: Host Portal Identity */}
          <div className="flex items-center gap-2">
            <div className="w-5 h-5 rounded-sm bg-accent text-slate-950 font-bold flex items-center justify-center">
              <Building className="w-3 h-3" />
            </div>
            <span className="font-semibold text-foreground">ParkBnB Host Operations Console</span>
          </div>

          {/* Center: Legal & Operations Links */}
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs">
            <Link href="/host/earnings" className="hover:text-primary transition-colors inline-flex items-center gap-1">
              <DollarSign className="w-3 h-3 text-emerald-600" />
              <span>Payouts</span>
            </Link>
            <Link href="/privacy-policy" className="hover:text-primary transition-colors">
              Privacy Policy
            </Link>
            <Link href="/terms-and-conditions" className="hover:text-primary transition-colors">
              Terms &amp; Conditions
            </Link>
            <Link href="/cancellation-refund" className="hover:text-primary transition-colors">
              Cancellation &amp; Refunds
            </Link>
            <Link href="/data-deletion" className="hover:text-primary transition-colors">
              Data Deletion
            </Link>
            <Link href="/contact" className="hover:text-primary transition-colors">
              Contact Us
            </Link>
            <Link href="/about" className="hover:text-primary transition-colors">
              About Us
            </Link>
            <Link href="/safety-and-trust" className="hover:text-primary transition-colors inline-flex items-center gap-1">
              <ShieldCheck className="w-3 h-3 text-primary" />
              <span>Safety</span>
            </Link>
          </div>

          {/* Right: Copyright */}
          <div className="flex items-center gap-2 text-[11px]">
            <span>© {new Date().getFullYear()} ParkBnB</span>
          </div>
        </div>
      </div>
    </footer>
  );
}
