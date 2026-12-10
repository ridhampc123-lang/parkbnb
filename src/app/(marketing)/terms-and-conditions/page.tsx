import type { Metadata } from 'next';
import { legalRepository } from '@/lib/legal/legal-repository';
import { LegalDocumentView } from '@/components/legal/legal-document-view';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Terms & Conditions | ParkBnB',
  description:
    'Read the ParkBnB marketplace Terms & Conditions governing drivers, parking space owners, listings, scheduled & Quick Book reservations, payments, and overstay rules.',
  alternates: { canonical: '/terms-and-conditions' },
  robots: { index: true, follow: true },
};

export default async function TermsAndConditionsPage() {
  const [doc, settings] = await Promise.all([
    legalRepository.getPublishedDocument('terms_and_conditions'),
    legalRepository.getBusinessSettings(),
  ]);

  const hasMissingConfig = !settings.legal_entity_name || !settings.registered_address;

  return (
    <LegalDocumentView
      document={doc}
      badgeLabel="Marketplace Agreement"
      legalReviewNotice={
        hasMissingConfig
          ? 'Legal entity registration (entity name, CIN, GSTIN, and registered address) is pending administrator configuration. ParkBnB operates as an intermediary connecting independent parking owners with drivers and is not the owner of every listed parking bay. Review with qualified Indian legal counsel is recommended prior to commercial scale.'
          : undefined
      }
    />
  );
}
