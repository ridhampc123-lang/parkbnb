import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { marketplacePaymentService } from '@/lib/payments/marketplace-payment-service';
import { getRazorpayRouteConfig } from '@/lib/payments/razorpay-route';
import { redirect } from 'next/navigation';
import { HostOnboardingClient } from './onboarding-client';

export const dynamic = 'force-dynamic';

export default async function HostOnboardingPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login');
  }

  const [provider, routeAccount] = await Promise.all([
    repository.getProviderProfile(session.user.id),
    marketplacePaymentService.getOwnerRouteAccount(session.user.id),
  ]);

  // Never serialize raw PAN or full bank account numbers into client RSC props
  const safeProvider = provider
    ? {
        ...provider,
        pan_number: provider.pan_number ? `XXXXX${provider.pan_number.slice(-4)}` : null,
        bank_account_number: provider.bank_account_number
          ? `XXXX${provider.bank_account_number.slice(-4)}`
          : null,
      }
    : null;

  return (
    <HostOnboardingClient
      provider={safeProvider}
      profile={session.profile}
      routeAccount={routeAccount}
      routeEnabled={getRazorpayRouteConfig().routeEnabled}
    />
  );
}
