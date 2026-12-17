import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { repository } from '@/lib/db/supabase-repository';
import { filterConfirmedBookings } from '@/lib/booking/payment-visibility';
import { commissionService } from '@/lib/payments/commission-engine';
import { marketplacePaymentService } from '@/lib/payments/marketplace-payment-service';
import { getRazorpayRouteConfig } from '@/lib/payments/razorpay-route';
import { EarningsClient } from './earnings-client';

export const dynamic = 'force-dynamic';

export default async function HostEarningsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login');
  }

  const providerId = session.user.id;
  const store = getLocalStore();

  const [
    provider,
    rawBookings,
    effectiveCommission,
    ownerOverride,
    routeAccount,
    transfers,
    paymentLedgers,
    reversals,
  ] = await Promise.all([
    repository.getProviderProfile(providerId),
    repository.getBookingsByProvider(providerId),
    commissionService.resolveEffectiveCommissionForOwner(providerId),
    commissionService.getOwnerOverride(providerId),
    marketplacePaymentService.getOwnerRouteAccount(providerId),
    marketplacePaymentService.getTransfersByOwnerId(providerId),
    marketplacePaymentService.getAllPaymentLedger(500),
    marketplacePaymentService.getAllReversals(500),
  ]);

  const bookings = filterConfirmedBookings(rawBookings);
  const ledger = store.getProviderLedger(providerId);
  const myPaymentLedgers = paymentLedgers.filter((l) => l.owner_id === providerId);
  const transferIds = new Set(transfers.map((t) => t.id));
  const myReversals = reversals.filter((r) => transferIds.has(r.transfer_record_id));

  // Mask sensitive identifiers before passing down to client UI
  const safeProvider = provider
    ? {
        ...provider,
        pan_number: provider.pan_number ? `XXXXX${provider.pan_number.slice(-4)}` : null,
        bank_account_number: provider.bank_account_number
          ? `XXXX${provider.bank_account_number.slice(-4)}`
          : null,
      }
    : undefined;

  return (
    <EarningsClient
      provider={safeProvider}
      ledger={ledger}
      bookings={bookings}
      transfers={transfers}
      paymentLedgers={myPaymentLedgers}
      reversals={myReversals}
      routeAccount={routeAccount}
      effectiveCommissionPercentage={effectiveCommission.commissionPercentage}
      commissionSource={effectiveCommission.source}
      ownerOverride={ownerOverride}
      routeEnabled={getRazorpayRouteConfig().routeEnabled}
      routeMode={getRazorpayRouteConfig().mode}
    />
  );
}
