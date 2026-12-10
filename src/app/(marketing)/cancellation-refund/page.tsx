import type { Metadata } from 'next';
import Link from 'next/link';
import { ShieldAlert, LifeBuoy, CreditCard } from 'lucide-react';
import { legalRepository } from '@/lib/legal/legal-repository';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { LegalDocumentView } from '@/components/legal/legal-document-view';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Cancellation & Refund Policy | ParkBnB',
  description:
    'ParkBnB Cancellation & Refund Policy covering restricted voluntary cancellations, owner unavailability, duplicate payments, and Razorpay refund processing.',
  alternates: { canonical: '/cancellation-refund' },
  robots: { index: true, follow: true },
};

export default async function CancellationRefundPage() {
  const [doc, activePolicy] = await Promise.all([
    legalRepository.getPublishedDocument('cancellation_refund'),
    cancellationRepo.getActivePolicy('standard_parking'),
  ]);

  return (
    <LegalDocumentView
      document={doc}
      badgeLabel={`Booking Protection • ${activePolicy.policy_version}`}
      topBanner={
        <div className="bg-amber-50 border border-amber-300 text-amber-950 p-5 rounded-card space-y-2 shadow-xs text-xs">
          <div className="font-extrabold flex items-center gap-2 text-amber-900 text-sm">
            <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
            <span>Important Pre-Payment Booking Rule (Live Policy {activePolicy.policy_version})</span>
          </div>
          <p className="text-amber-900 leading-relaxed">
            {activePolicy.description}
          </p>
        </div>
      }
      bottomSlot={
        <div className="space-y-4">
          <div className="p-4 rounded-control bg-surface-muted border border-border space-y-2">
            <div className="text-xs font-bold text-foreground">
              Active Checkout Policy Clause ({activePolicy.name} — {activePolicy.policy_version})
            </div>
            <div className="whitespace-pre-line text-[11px] text-muted-foreground leading-relaxed font-medium">
              {activePolicy.policy_content}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <Link
              href="/account/payments"
              className="inline-flex items-center gap-1.5 text-primary font-bold hover:underline"
            >
              <CreditCard className="w-3.5 h-3.5" />
              <span>Track Refunds in Account Payments</span>
            </Link>
            <Link
              href="/contact?category=payment_refund"
              className="inline-flex items-center gap-1.5 text-primary font-bold hover:underline"
            >
              <LifeBuoy className="w-3.5 h-3.5" />
              <span>Payment &amp; Refund Support</span>
            </Link>
          </div>
        </div>
      }
    />
  );
}
