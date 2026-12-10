import { permanentRedirect } from 'next/navigation';

export default function LegacyPrivacyRedirectPage() {
  permanentRedirect('/privacy-policy');
}
