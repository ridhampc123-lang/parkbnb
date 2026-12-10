import { permanentRedirect } from 'next/navigation';

export default function LegacyTermsRedirectPage() {
  permanentRedirect('/terms-and-conditions');
}
