import { permanentRedirect } from 'next/navigation';

export default function LegacyCancellationRedirectPage() {
  permanentRedirect('/cancellation-refund');
}
