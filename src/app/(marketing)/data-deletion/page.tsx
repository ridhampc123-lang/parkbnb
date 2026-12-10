import type { Metadata } from 'next';
import Link from 'next/link';
import { Trash2, UserCheck, Building, Mail, ArrowRight } from 'lucide-react';
import { getServerSession } from '@/lib/auth/session';
import { hasVerifiedSession } from '@/lib/auth/rbac';
import { legalRepository } from '@/lib/legal/legal-repository';
import { LegalDocumentView } from '@/components/legal/legal-document-view';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Data Deletion Policy | ParkBnB',
  description:
    'Learn how customers and parking owners can request account deletion, data anonymization, identity verification, and statutory data retention on ParkBnB.',
  alternates: { canonical: '/data-deletion' },
  robots: { index: true, follow: true },
};

export default async function DataDeletionPage() {
  const [doc, session] = await Promise.all([
    legalRepository.getPublishedDocument('data_deletion'),
    getServerSession(),
  ]);

  const isAuth = hasVerifiedSession(session);
  const deletionTarget =
    isAuth && session.role === 'provider'
      ? '/host/settings#delete-account'
      : isAuth
        ? '/account/profile#delete-account'
        : '/login?redirect=/account/profile';

  return (
    <LegalDocumentView
      document={doc}
      badgeLabel="DPDP Erasure & Retention"
      topBanner={
        <div className="bg-surface border border-border rounded-card p-5 sm:p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-sm font-bold text-foreground flex items-center gap-2">
              <Trash2 className="w-4 h-4 text-danger" />
              <span>Ready to Submit an Account Deletion Request?</span>
            </div>
            <p className="text-xs text-muted-foreground max-w-2xl leading-relaxed">
              Authenticated customers and parking owners can initiate an identity-verified deletion
              request directly from their account settings, track review status, and inspect
              retention notices.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Link
              href={deletionTarget}
              className="px-4 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control inline-flex items-center gap-1.5 transition-colors"
            >
              {isAuth && session.role === 'provider' ? (
                <Building className="w-3.5 h-3.5" />
              ) : (
                <UserCheck className="w-3.5 h-3.5" />
              )}
              <span>
                {isAuth ? 'Open Account Deletion Settings' : 'Sign In to Request Deletion'}
              </span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>

            <Link
              href="/contact?category=privacy_deletion"
              className="px-4 py-2 border border-border bg-surface-muted hover:bg-border/60 text-foreground text-xs font-semibold rounded-control inline-flex items-center gap-1.5 transition-colors"
            >
              <Mail className="w-3.5 h-3.5 text-primary" />
              <span>Privacy Enquiry Form</span>
            </Link>
          </div>
        </div>
      }
    />
  );
}
