import type { Metadata } from 'next';
import { legalRepository } from '@/lib/legal/legal-repository';
import { LegalDocumentView } from '@/components/legal/legal-document-view';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Privacy Policy | ParkBnB',
  description:
    'Learn how ParkBnB collects, minimizes, processes, stores, and protects personal data across India under the DPDP Act, 2023 and IT Act, 2000.',
  alternates: { canonical: '/privacy-policy' },
  robots: { index: true, follow: true },
};

export default async function PrivacyPolicyPage() {
  const [doc, settings] = await Promise.all([
    legalRepository.getPublishedDocument('privacy_policy'),
    legalRepository.getBusinessSettings(),
  ]);

  const hasMissingBusinessConfig =
    !settings.legal_entity_name || !settings.grievance_officer_email;

  return (
    <LegalDocumentView
      document={doc}
      badgeLabel="DPDP Act 2023 & IT Act 2000"
      legalReviewNotice={
        hasMissingBusinessConfig
          ? 'Certain operator legal entity, registered address, or Grievance Officer fields are awaiting administrator configuration in Admin → Legal & Compliance. Placeholder details are intentionally not published. Statutory DPDP Rules, 2025 provisions apply according to phased government commencement and remain subject to professional legal review.'
          : 'Published with administrator-configured entity and grievance details. Statutory provisions under the DPDP Act, 2023 and DPDP Rules, 2025 apply in accordance with official commencement notifications.'
      }
    />
  );
}
