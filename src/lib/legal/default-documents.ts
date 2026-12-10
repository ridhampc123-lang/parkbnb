import { LegalBusinessSettings, LegalDocument, LegalDocumentType } from '@/types/database';

export const DEFAULT_LEGAL_BUSINESS_SETTINGS: LegalBusinessSettings = {
  id: 'default',
  brand_name: 'ParkBnB',
  legal_entity_name: null,
  company_registration_cin: null,
  gstin: null,
  registered_address: null,
  support_email: process.env.EMAIL_FROM?.trim() || null,
  support_phone: null,
  privacy_email: null,
  grievance_officer_name: null,
  grievance_officer_designation: null,
  grievance_officer_email: null,
  grievance_officer_phone: null,
  grievance_officer_address: null,
  governing_jurisdiction:
    'India (Specific court jurisdiction pending verified business entity registration)',
  updated_by: null,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};

export interface PolicyMetadataEntry {
  documentType: LegalDocumentType;
  slug: string;
  route: string;
  label: string;
  shortDescription: string;
}

export const LEGAL_PAGE_REGISTRY: Record<LegalDocumentType, PolicyMetadataEntry> = {
  privacy_policy: {
    documentType: 'privacy_policy',
    slug: 'privacy-policy',
    route: '/privacy-policy',
    label: 'Privacy Policy',
    shortDescription: 'How ParkBnB collects, minimizes, processes, stores, and protects personal data.',
  },
  terms_and_conditions: {
    documentType: 'terms_and_conditions',
    slug: 'terms-and-conditions',
    route: '/terms-and-conditions',
    label: 'Terms & Conditions',
    shortDescription: 'Marketplace terms governing drivers, parking owners, listings, bookings, and settlements.',
  },
  cancellation_refund: {
    documentType: 'cancellation_refund',
    slug: 'cancellation-refund',
    route: '/cancellation-refund',
    label: 'Cancellation & Refund Policy',
    shortDescription: 'Booking protection, cancellation requests, owner unavailability, and Razorpay refund rules.',
  },
  data_deletion: {
    documentType: 'data_deletion',
    slug: 'data-deletion',
    route: '/data-deletion',
    label: 'Data Deletion Policy',
    shortDescription: 'How users can request account deletion, data anonymization, and statutory retention.',
  },
  contact: {
    documentType: 'contact',
    slug: 'contact',
    route: '/contact',
    label: 'Contact Us',
    shortDescription: 'Verified support channels, booking/owner assistance, and grievance redressal.',
  },
  about: {
    documentType: 'about',
    slug: 'about',
    route: '/about',
    label: 'About Us',
    shortDescription: 'Overview of the ParkBnB peer-to-peer parking marketplace platform.',
  },
};

export function formatBusinessConfigSummary(settings: LegalBusinessSettings): {
  entityName: string;
  cin: string;
  gstin: string;
  registeredAddress: string;
  supportEmail: string;
  supportPhone: string;
  privacyEmail: string;
  grievanceName: string;
  grievanceDesignation: string;
  grievanceEmail: string;
  grievancePhone: string;
  grievanceAddress: string;
  jurisdiction: string;
} {
  return {
    entityName:
      settings.legal_entity_name?.trim() ||
      'Pending configuration by Platform Administrator (ParkBnB Operator)',
    cin: settings.company_registration_cin?.trim() || 'Not yet configured by administrator',
    gstin: settings.gstin?.trim() || 'Not yet configured by administrator',
    registeredAddress:
      settings.registered_address?.trim() || 'Not yet configured by administrator',
    supportEmail:
      settings.support_email?.trim() ||
      'Configured via Admin Legal Settings (use /contact form in the meantime)',
    supportPhone:
      settings.support_phone?.trim() || 'Not published (use /contact or in-app support desk)',
    privacyEmail:
      settings.privacy_email?.trim() ||
      settings.support_email?.trim() ||
      'Configured via Admin Legal Settings (submit via /contact)',
    grievanceName:
      settings.grievance_officer_name?.trim() || 'To be designated by platform operator',
    grievanceDesignation:
      settings.grievance_officer_designation?.trim() || 'Grievance Officer (Pending configuration)',
    grievanceEmail:
      settings.grievance_officer_email?.trim() ||
      settings.privacy_email?.trim() ||
      settings.support_email?.trim() ||
      'Submit via /contact (Complaint & Grievance category)',
    grievancePhone:
      settings.grievance_officer_phone?.trim() || 'Not published (submit via /contact)',
    grievanceAddress:
      settings.grievance_officer_address?.trim() ||
      settings.registered_address?.trim() ||
      'Pending business address configuration',
    jurisdiction: settings.governing_jurisdiction?.trim() || 'India',
  };
}

export function buildDefaultLegalDocuments(
  settings: LegalBusinessSettings = DEFAULT_LEGAL_BUSINESS_SETTINGS
): Record<LegalDocumentType, LegalDocument> {
  const cfg = formatBusinessConfigSummary(settings);
  const now = '2026-12-10T00:00:00.000Z';

  return {
    privacy_policy: {
      id: '00000000-0000-4000-b000-000000000001',
      document_type: 'privacy_policy',
      title: 'Privacy Policy',
      slug: 'privacy-policy',
      version: 'v2.0.0',
      summary:
        'Explains how ParkBnB collects, minimizes, uses, shares, retains, and protects personal data across India, aligned with the DPDP Act, 2023 and IT Act, 2000.',
      status: 'published',
      requires_reconsent: false,
      effective_at: now,
      published_at: now,
      created_at: now,
      updated_at: now,
      content: `## 1. Introduction & Scope
This Privacy Policy explains how ${settings.brand_name} (operated by: ${cfg.entityName}) collects, uses, discloses, retains, and safeguards personal data when you visit our web application, search for parking spaces, book scheduled or instant ("Quick Book") parking, list a parking space, or communicate with support.
Note on Regulatory Alignment: This policy is drafted with reference to India's Digital Personal Data Protection Act, 2023 ("DPDP Act"), the Digital Personal Data Protection Rules, 2025 (subject to phased statutory commencement), and applicable provisions of the Information Technology Act, 2000 and rules thereunder. Sections referencing entity registration, grievance officer contact, and jurisdiction remain subject to formal legal counsel review and administrator configuration.

## 2. Types of Users
This policy applies to:
- **Customers / Drivers:** Individuals searching for, reserving, checking into, extending, and paying for parking spaces.
- **Parking Owners / Hosts:** Individuals, residential society members, commercial lot operators, or authorized agents listing parking spaces and receiving booking settlements.
- **Public Visitors:** Individuals browsing public discovery, search, and informational pages without an authenticated session.
- **Authorized Staff & Administrators:** Operations, verification, finance, and support personnel accessing restricted administrative consoles under role-based access control (RBAC).

## 3. Information We Collect
We collect only personal data reasonably required to operate the parking marketplace:
- **Personal Identification & Account Information:** Full legal name, email address, Indian mobile phone number, OTP verification status, authentication identifiers, role, and encrypted/salted password hashes (when password authentication is set).
- **Pseudonymous Public Identifiers:** System-generated reference identifiers (\`PBN-C-*\` for customers, \`PBN-O-*\` for owners, \`PBN-S-*\` for spaces, and \`PBN-REF-*\` for booking passes) used to shield direct contact details in day-to-day operations.
- **Parking Location & GPS Information:**
  - *Manually Selected Locations:* City, locality, area, postal PIN code, and destination search filters selected by you or stored in location preference cookies.
  - *Precise Device Location (Optional):* Browser/device GPS coordinates (\`navigator.geolocation\`) are accessed ONLY when you explicitly trigger a "Use My Location" / Quick Book nearby discovery action and grant browser permission. You may revoke location permission at any time in your browser or device settings and continue using manual city/locality search.
- **Vehicle Information:** Vehicle registration / license plate number, vehicle category (e.g., hatchback, sedan, SUV, two-wheeler, EV), and optional make, model, or color.
- **Booking History & Access Records:** Reservation timestamps, duration, assigned bay identifier, gate check-in/check-out/departure-declaration timestamps, overstay calculations, extension records, and in-app booking messages between booked participants.
- **Parking-Owner Listing & Settlement Information:** Property address, coordinates, landmark, parking specifications, photos uploaded to storage, weekly availability rules, owner block schedules, business/property name, PAN/GSTIN (where provided), and payout destination details (bank account holder name, bank name, account number, IFSC code, or UPI VPA).
- **Payment & Transaction Metadata:** Razorpay order IDs, payment IDs, cryptographic payment signatures, payment method label, transaction amounts, platform fee/GST breakdowns, and refund status references. **ParkBnB does NOT store full credit/debit card numbers, CVV codes, netbanking passwords, or UPI PINs.**
- **Customer Support, Contact & Consent Communications:** Support tickets, contact/grievance submissions, deletion requests, and immutable timestamps/versions of legal policies you explicitly accept.
- **Device & Technical Information:** Standard request headers (such as user-agent and IP address at security/consent checkpoints), service worker / push notification device tokens (FCM tokens only if you opt in to push notifications), and essential session cookies.

## 4. Why We Collect & How We Use Information
We process data for specific, lawful purposes:
- Authenticating users via OTP or email/password and maintaining secure HTTP-only sessions.
- Evaluating real-time parking availability, preventing double-bookings via temporary holds, and issuing booking passes.
- Facilitating payment capture, split ledger accounting, owner payouts, overstay settlement, and verified refunds.
- Enforcing our Mutual Privacy Shield so drivers and owners do not receive each other's personal phone numbers or emails during standard bookings.
- Sending operational alerts (check-in confirmations, 10/15-minute checkout reminders, overstay alerts, and cancellation/refund updates).
- Detecting fraud, resolving disputes, maintaining financial audit trails, and complying with Indian tax, consumer, and law enforcement obligations.

## 5. Cookies & Browser Storage
ParkBnB uses strictly necessary functional cookies and browser storage:
- \`parkbnb_auth_token\` and Supabase auth session cookies (\`sb-*\`): HTTP-only authentication and session continuity.
- City/location preference cookies (\`parkbnb_city_id\`, \`parkbnb_city_name\`, etc.) and temporary checkout intent storage (\`sessionStorage\`) to preserve selected search/booking details across login redirects.
- ParkBnB does not sell personal data or deploy third-party ad-tracking cookies.

## 6. Third-Party Infrastructure & Service Providers
ParkBnB relies on vetted infrastructure and payment providers strictly for service delivery:
- **Supabase (Database, Authentication & Storage):** Hosts PostgreSQL tables protected by Row Level Security (RLS), authentication records, and uploaded parking media objects in Supabase Storage.
- **Razorpay (Payment Processing):** Processes customer payments, order creation, webhook notifications, and verified refunds under Razorpay's own applicable terms, RBI payment aggregator rules, and privacy policy.
- **Firebase Cloud Messaging (FCM):** Used only when push notifications are configured and enabled by the user to deliver real-time booking and checkout reminders.
- **Google Maps Links / Geocoding:** Destination links open Google Maps directions using facility coordinates or addresses.

## 7. Data Sharing Between Customers & Parking Owners
ParkBnB enforces a Mutual Privacy Shield:
- **What Parking Owners See:** Masked driver name (e.g., \`Rahul S.\`), booking privacy reference (\`PBN-REF-*\`), authorized vehicle license plate, assigned bay, and reservation time window. Owners do NOT see your personal phone number, email address, or home address.
- **What Customers See:** Facility address/navigation link, assigned bay identifier, gate access instructions, and masked/public host reference (\`PBN-O-*\`). Customers do NOT see the owner's personal phone number, bank account, or private internal block notes.
- **Authorized Legal & Incident Disclosures:** Verified identity or booking records may be accessed internally by authorized staff (logged in \`customer_data_access_logs\`) or disclosed to law enforcement / insurers in response to lawful requests, court orders, or serious incident investigations.

## 8. Data Security Practices
- Cryptographic session signing, scrypt salted password hashing, timing-safe HMAC signature verification for Razorpay payments and webhooks, and PostgreSQL Row Level Security (RLS) policies across user, host, and admin tables.
- Service-role/secret database credentials are restricted strictly to trusted server-side environments and never exposed to browser code.
- No system is completely immune to risk; we do not claim unverified third-party security certifications.

## 9. Data Retention & Account Deletion
We retain personal profile details only while your account is active or as required to resolve open bookings, payouts, or disputes. Upon an approved deletion request, eligible personal identifiers are deleted or irreversibly anonymized, while payment transactions, tax/GST ledger entries, consent evidence, and dispute records may be retained under restricted access as required under Indian tax, accounting, and legal statutes. See our [Data Deletion Policy](/data-deletion) for full details.

## 10. Your Privacy Rights & Grievance Redressal
Subject to applicable Indian law (including the DPDP Act, 2023 once relevant provisions are in force), you may:
- Review and update your profile and notification preferences in your Account Settings.
- Revoke optional browser location or push notification permissions at any time.
- Request account deletion / erasure via Profile / Host Settings or our [Data Deletion Policy](/data-deletion) page.
- Submit a privacy inquiry or grievance via our [Contact Us](/contact) page.

**Privacy & Grievance Contact Configuration:**
- **Privacy Contact Email:** ${cfg.privacyEmail}
- **Grievance Officer:** ${cfg.grievanceName} (${cfg.grievanceDesignation})
- **Grievance Email:** ${cfg.grievanceEmail}
- **Grievance Phone:** ${cfg.grievancePhone}
- **Grievance / Registered Address:** ${cfg.grievanceAddress}

## 11. Children's Data
ParkBnB is intended only for individuals 18 years of age or older who are legally eligible to hold a driving license, own/operate a vehicle, or contract for property/parking access in India. We do not knowingly collect personal data from minors under 18.

## 12. Changes to This Policy
Material updates to this Privacy Policy will be published with a new version number and effective date. Where required, renewed acceptance will be requested at your next login or booking.`,
    },

    terms_and_conditions: {
      id: '00000000-0000-4000-b000-000000000002',
      document_type: 'terms_and_conditions',
      title: 'Terms & Conditions',
      slug: 'terms-and-conditions',
      version: 'v2.0.0',
      summary:
        'Marketplace terms governing drivers, parking owners, listings, scheduled & Quick Book reservations, payments, overstays, and disputes.',
      status: 'published',
      requires_reconsent: false,
      effective_at: now,
      published_at: now,
      created_at: now,
      updated_at: now,
      content: `## 1. Acceptance of Terms
By registering an account, listing a parking space, or booking parking through ${settings.brand_name} (operated by: ${cfg.entityName}), you agree to be bound by these Terms & Conditions, our [Privacy Policy](/privacy-policy), our [Cancellation & Refund Policy](/cancellation-refund), and our [Data Deletion Policy](/data-deletion).
Notice: Specific legal entity details (${cfg.entityName}), CIN (${cfg.cin}), GSTIN (${cfg.gstin}), and jurisdiction (${cfg.jurisdiction}) are administrator-configured and should be reviewed with qualified Indian legal counsel prior to full commercial scaling.

## 2. Definitions & Marketplace Role
- **Platform:** ${settings.brand_name} operates an online peer-to-peer parking marketplace connecting independent Parking Owners ("Hosts") with Drivers ("Customers").
- **Intermediary Status:** ${settings.brand_name} does NOT own, lease, possess, or physically operate every listed parking space. Each parking space is offered by an independent Host who warrants legal authority to grant temporary vehicle parking access.

## 3. Eligibility & Registration
Users must be at least 18 years old and legally competent to enter into a binding contract under the Indian Contract Act, 1872. You must provide accurate name, contact, and (where applicable) vehicle or payout details and keep your credentials secure.

## 4. Customer / Driver Responsibilities
- Park only the confirmed vehicle registration plate inside the assigned bay and follow all gate, height-limit, and society access instructions.
- Maintain valid motor vehicle insurance and road-worthiness compliance under the Motor Vehicles Act, 1988.
- Arrive and vacate within your confirmed reservation window (or extend/settle overstay charges promptly).
- Do not engage in illegal activities, hazardous material storage, or harassment of hosts or security personnel.

## 5. Parking Owner / Host Responsibilities & Listing Requirements
- **Legal Authority & Permissions:** Hosts represent and warrant that they hold valid ownership, allotment, commercial authorization, or written residential society/association permission (NOC) to offer temporary visitor parking on the listed space.
- **Accuracy of Listings:** Hosts must maintain accurate address, coordinates, bay identifier, vehicle type compatibility, height limits, EV charging disclosures, pricing, and gate instructions.
- **Availability & Closure Controls:** Hosts must manage operating schedules, weekly hours, and temporary availability blocks accurately. Hosts may not arbitrarily deny gate entry or cancel confirmed bookings without valid operational cause.
- **Tax & Payout Compliance:** Hosts are responsible for providing accurate bank/UPI details and applicable tax identifiers (PAN/GSTIN) and complying with their own income tax/GST obligations.

## 6. Booking Procedures (Scheduled & Quick Book / Park Now)
- **Scheduled Bookings:** Customers select arrival/departure dates and times, verify live slot availability, lock a temporary reservation hold (default 10 minutes), review the full price breakdown and policies, accept applicable terms, and complete Razorpay payment.
- **Quick Book / Park Now:** Customers discover immediately available nearby spaces for instant start, lock a short atomic hold (configured by platform ops, e.g., 5 minutes), confirm policy acceptance, and pay via Razorpay.
- **Booking Confirmation:** A booking is confirmed ONLY after server-side policy acceptance is recorded, hold/availability checks pass, and Razorpay payment signature or verified webhook capture is validated.

## 7. Payments, Platform Commission & Owner Settlements
- All payments are processed in Indian Rupees (INR) via Razorpay.
- Pricing displays the base parking charge, platform convenience/service fee (configurable by platform operations, default 15%), and applicable GST on the platform fee (default 18%).
- Owner earnings are tracked in the platform ledger after deducting applicable platform fees. Settlement timing depends on completed booking status, absence of open disputes/overstays, and payout processing schedules; ParkBnB does not make unsupported instant-settlement guarantees.

## 8. Booking Duration, Early Departure, Extensions & Overstay
- **Early Departure:** Leaving earlier than the scheduled checkout time does not automatically entitle the customer to a partial refund.
- **Extensions:** Where enabled by the Host and when no subsequent conflicting booking exists, customers may request a paid extension prior to checkout.
- **Late Checkout & Overstay:** Hosts may configure a grace period (default 10 minutes) and an overstay hourly multiplier (default 1.5x). Remaining past the grace period without an approved extension accrues overstay charges that must be settled before the bay is cleared or accounted against the booking.
- **Owner Unavailability:** If an owner cannot provide the confirmed space upon arrival, the customer should immediately report the issue via booking support; verified owner unavailability qualifies for a full refund under the Cancellation & Refund Policy.

## 9. Prohibited Activities & Fraudulent Listings
Users must not create fake listings, manipulate availability or reviews, attempt payment/webhook tampering, bypass platform privacy controls, scrape data, or submit fraudulent refund or deletion requests. Accounts violating these rules may be restricted, suspended, or terminated.

## 10. Disputes, Liability & Force Majeure
- Disputes between drivers and hosts are reviewed by Operations using booking logs, check-in/out timestamps, photos, and payment records.
- Nothing in these Terms excludes or limits liability where exclusion is prohibited by applicable Indian law (including statutory consumer rights under the Consumer Protection Act, 2019). Subject to applicable law, ParkBnB acts as an online marketplace intermediary and is not liable for independent acts of hosts, drivers, weather events, power/network outages, government restrictions, or other force majeure events beyond reasonable control.

## 11. Intellectual Property & Changes
All ParkBnB software, branding, and UI assets remain the intellectual property of the platform operator. Material updates to these Terms will be versioned and published with an updated effective date.

## 12. Governing Law & Contact
These Terms are governed by the laws of India. Jurisdiction: ${cfg.jurisdiction}. For support or grievances, see [Contact Us](/contact) (Support Email: ${cfg.supportEmail}).`,
    },

    cancellation_refund: {
      id: '00000000-0000-4000-b000-000000000003',
      document_type: 'cancellation_refund',
      title: 'Cancellation & Refund Policy',
      slug: 'cancellation-refund',
      version: 'v2.0.0',
      summary:
        'Explains restricted voluntary cancellations on confirmed bookings, exceptional review requests, owner unavailability refunds, duplicate payments, and Razorpay refund settlement.',
      status: 'published',
      requires_reconsent: false,
      effective_at: now,
      published_at: now,
      created_at: now,
      updated_at: now,
      content: `## 1. Confirmed Bookings Are Protected Inventory
When your payment is captured and a booking is confirmed, the parking owner reserves that specific bay exclusively for your vehicle during the booked window. Accordingly, customers cannot freely self-cancel confirmed bookings, and voluntary customer cancellations are generally non-refundable.

## 2. How to Submit a Cancellation Request (Exceptional Review)
If you encounter a genuine emergency or unavoidable issue, open your booking pass in **Account → Bookings** and submit a **Cancellation Request**.
- Submitting a request places the booking into review by our Operations team; it does **not** automatically cancel the booking or trigger an automatic refund.
- Our team reviews the request details, timing, and host status before recording an approval or rejection decision.

## 3. Owner-Caused Unavailability & Gate Access Denial
Parking owners are prohibited from casually cancelling confirmed reservations. If an owner reports that the booked space is unavailable or you are denied gate access upon arrival (and this is verified by Operations), you are eligible for a **100% full refund** to your original payment method, and the owner's account may face restriction flags for repeated unavailability.

## 4. Failed Bookings After Payment & Duplicate Payments
- **Hold Expiry / Race Condition After Payment:** If a payment is captured after your temporary hold expired or a slot conflict occurred before confirmation, the booking is not confirmed and the captured amount is queued for full refund reconciliation.
- **Duplicate Payments:** If Razorpay webhooks or verification detect multiple captures for the same booking, the duplicate capture is flagged and queued for automated/verified refund via Razorpay using idempotency keys.

## 5. Partial & Full Refund Eligibility
- **Full Refunds:** Apply to verified owner unavailability, confirmed platform/listing failures, late payments where booking could not be confirmed, and verified duplicate captures.
- **Partial / Discretionary Refunds:** May be approved by authorized administrators only after documented review of exceptional cancellation requests or partial service disruptions.

## 6. Razorpay Refund Processing & Verification
- Refunds are initiated strictly through the server-side **Razorpay Refunds API** to your original payment source (UPI, card, netbanking, or wallet).
- ParkBnB never marks a refund as \`completed\` until Razorpay confirms settlement via API response or verified webhook (\`refund.processed\`).
- Bank and payment-network settlement times depend on Razorpay and your issuing bank/UPI provider; ParkBnB does not guarantee instant refunds (typical banking timelines vary by bank and payment method).

## 7. Tracking Refunds & Raising Disputes
You can track live refund status (\`pending\`, \`processing\`, \`completed\`, \`failed\`) in **Account → Payments & Refunds**. If a refund fails transiently, Operations can retry or reconcile it via Razorpay. For unresolved billing or refund disputes, reach out via [Contact Us](/contact) or **Account → Support**.`,
    },

    data_deletion: {
      id: '00000000-0000-4000-b000-000000000004',
      document_type: 'data_deletion',
      title: 'Data Deletion Policy',
      slug: 'data-deletion',
      version: 'v2.0.0',
      summary:
        'Explains who can request account deletion, identity verification, active booking/payout checks, what is deleted vs anonymized, and statutory retention.',
      status: 'published',
      requires_reconsent: false,
      effective_at: now,
      published_at: now,
      created_at: now,
      updated_at: now,
      content: `## 1. Who Can Request Account & Data Deletion
Any authenticated ParkBnB **Customer / Driver** or **Parking Owner / Host** may request deletion of their account and erasure of eligible personal data under applicable Indian data protection law (including the DPDP Act, 2023).

## 2. How to Submit a Deletion Request
- **Customers:** Go to **Account → Profile & Privacy Settings → Delete Account** (or direct link \`/account/profile#delete-account\`).
- **Parking Owners / Hosts:** Go to **Host Portal → Settings → Delete Account** (\`/host/settings#delete-account\`).
- **Users Unable to Sign In:** Contact our privacy desk via [Contact Us](/contact) (select **Privacy & Data Deletion**) for assisted identity verification.

## 3. Identity Verification & Duplicate Request Protection
To prevent unauthorized account termination:
- You must be authenticated and complete an explicit confirmation step (including password verification or fresh OTP/re-authentication check where applicable).
- Only one active deletion request per account may be open at a time. You can view your live request status (\`pending\`, \`under_review\`, \`approved\`, \`processing\`, \`completed\`, or \`rejected\`) inside your account settings.

## 4. Pre-Deletion Checks (Active Bookings, Disputes & Owner Obligations)
Account deletion is **not** instantaneous or unconditional if active obligations exist:
- **Customer Checks:** Active or upcoming confirmed bookings, overdue checkouts, unresolved cancellation requests, or open payment/dispute tickets must be completed, resolved, or settled before deletion can be finalized.
- **Parking Owner Checks:** Active listings, upcoming bookings, unresolved cancellations, open disputes, or pending escrow payouts must be resolved or transferred/settled through an authorized process. ParkBnB will never silently cancel confirmed customer bookings during owner deletion.

## 5. What Is Deleted vs. Anonymized vs. Retained
Upon approved processing by an authorized administrator through our server-side deletion engine:
- **Deleted / Revoked:** Notification preferences, push device tokens, non-essential preferences, expired holds, unused vehicle records, eligible uploaded media objects (where no retained booking/dispute requires them), and authentication access (account login disabled/revoked).
- **Anonymized / Minimized:** If you have historical bookings or financial records, your profile name, email, phone number, and password credentials are scrubbed/pseudonymized (\`Deleted User\`) so your personal identity is removed from operational views.
- **Retained Under Restricted Access:** Payment transaction references, Razorpay order/refund IDs, GST/commission financial ledger entries, fraud/dispute records, and historical policy consent evidence must be retained for statutory Indian tax, accounting, payment-reconciliation, and legal defense periods (with documented legal basis and retention review dates).

## 6. Review & Outcome Notification
Administrators review pending deletion requests, record the decision and any statutory retention reason, and execute deletion/anonymization safely. You are notified in-app of status changes until completion, and your active sessions are revoked upon completion. For questions, visit [Contact Us](/contact) or email ${cfg.privacyEmail}.`,
    },

    contact: {
      id: '00000000-0000-4000-b000-000000000005',
      document_type: 'contact',
      title: 'Contact Us & Grievance Redressal',
      slug: 'contact',
      version: 'v2.0.0',
      summary:
        'Verified support channels, online support/grievance intake form, and administrator-configured entity and grievance officer details.',
      status: 'published',
      requires_reconsent: false,
      effective_at: now,
      published_at: now,
      created_at: now,
      updated_at: now,
      content: `## 1. Support & Grievance Channels
Use the verified contact form on this page to reach the appropriate ParkBnB team:
- **Booking Support:** Gate access issues, check-in/checkout questions, extensions, or arrival directions.
- **Parking Owner Support:** Listing verification, society NOC requirements, availability controls, and payout queries.
- **Payment & Refund Support:** Razorpay payment verification, duplicate payment checks, and refund status tracking.
- **Privacy & Data Deletion Enquiries:** Personal data access, correction, consent, or account deletion follow-ups.
- **Complaints & Formal Grievances:** Escalations regarding marketplace conduct, service failures, or policy disputes.

## 2. Verified Operator & Grievance Configuration
Only administrator-verified details are published below. Unconfigured fields indicate pending business configuration rather than placeholder details:
- **Brand / Platform:** ${settings.brand_name}
- **Legal Entity Name:** ${cfg.entityName}
- **Support Email:** ${cfg.supportEmail}
- **Support Phone:** ${cfg.supportPhone}
- **Privacy Enquiries:** ${cfg.privacyEmail}
- **Grievance Officer:** ${cfg.grievanceName} (${cfg.grievanceDesignation})
- **Grievance Email:** ${cfg.grievanceEmail}
- **Grievance Phone:** ${cfg.grievancePhone}
- **Registered / Grievance Address:** ${cfg.grievanceAddress}`,
    },

    about: {
      id: '00000000-0000-4000-b000-000000000006',
      document_type: 'about',
      title: 'About ParkBnB',
      slug: 'about',
      version: 'v2.0.0',
      summary:
        'How ParkBnB connects drivers seeking reliable parking with verified residential and commercial space owners across India.',
      status: 'published',
      requires_reconsent: false,
      effective_at: now,
      published_at: now,
      created_at: now,
      updated_at: now,
      content: `## 1. What ParkBnB Does
${settings.brand_name} is an India-focused peer-to-peer parking marketplace built to solve urban parking friction by matching drivers with underutilized residential, commercial, and private parking spaces.

## 2. For Drivers & Customers
- **Discover Parking:** Search verified spaces by city, locality, destination, PIN code, or optional browser GPS proximity.
- **Compare Spaces:** Inspect transparent hourly/daily rates, parking types (covered, basement, multi-level, open), vehicle compatibility, height limits, EV readiness, and operating schedules.
- **Book Your Way:** Reserve in advance with **Scheduled Parking** or book immediately nearby with **Quick Book (Park Now)** using temporary concurrency holds and Razorpay checkout.
- **Digital Pass & Direct Booking Chat:** Receive a digital pass with gate instructions and communicate securely inside booking chat without exposing personal phone numbers.

## 3. For Parking Owners & Hosts
- **List Eligible Unused Spaces:** Onboard residential society bays (with proper society permission/NOC), independent driveways, or commercial parking lots.
- **Full Operational Control:** Configure hourly/daily rates, weekly operating schedules, date/time availability blocks, open/closed switches, Quick Book rules, and overstay grace/multiplier settings.
- **Structured Settlements:** Track confirmed bookings, gate manifests, and platform-ledger earnings transparently in the Host Portal.

## 4. Platform Trust & Compliance Principles
- **Mutual Privacy Shield:** Pseudonymous public identifiers (\`PBN-C-*\`, \`PBN-O-*\`, \`PBN-S-*\`, \`PBN-REF-*\`) keep personal phone numbers and emails private between drivers and hosts.
- **Server-Side Payment & Policy Integrity:** Razorpay order verification, webhook signature validation, and versioned policy consent tracking protect both drivers and space owners.
- **Operator Entity Details:** ${cfg.entityName} (CIN: ${cfg.cin} • GSTIN: ${cfg.gstin}).`,
    },
  };
}
