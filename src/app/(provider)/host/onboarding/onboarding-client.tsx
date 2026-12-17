'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Building,
  ShieldCheck,
  CheckCircle2,
  Clock,
  AlertTriangle,
  FileText,
  CreditCard,
  ArrowRight,
  Info,
  Check,
  RefreshCw,
} from 'lucide-react';
import { ProviderProfile, Profile, OwnerRouteAccount } from '@/types/database';
import { submitHostOnboardingKYCAction } from '@/server/actions/host-actions';
import {
  onboardOwnerRouteAccountAction,
  syncOwnerRouteAccountAction,
} from '@/server/actions/payment-route-actions';

interface HostOnboardingClientProps {
  provider: ProviderProfile | null;
  profile: Profile | null;
  routeAccount?: OwnerRouteAccount | null;
  routeEnabled?: boolean;
}

export function HostOnboardingClient({
  provider,
  profile,
  routeAccount = null,
  routeEnabled = false,
}: HostOnboardingClientProps) {
  const router = useRouter();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [routeBusy, setRouteBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const status = provider?.verification_status || 'draft';

  // Form states (masked existing account numbers require fresh input only if user updates bank)
  const [providerType, setProviderType] = useState(provider?.provider_type || 'individual_residential');
  const [businessName, setBusinessName] = useState(provider?.business_name || '');
  const [panNumber, setPanNumber] = useState('');
  const [gstin, setGstin] = useState(provider?.gstin || '');
  const [authorityEvidence, setAuthorityEvidence] = useState('');
  const [bankName, setBankName] = useState(provider?.bank_name || '');
  const [bankAccountNumber, setBankAccountNumber] = useState('');
  const [confirmAccountNumber, setConfirmAccountNumber] = useState('');
  const [bankAccountHolder, setBankAccountHolder] = useState(
    provider?.bank_account_holder || profile?.full_name || ''
  );
  const [bankIfscCode, setBankIfscCode] = useState(provider?.bank_ifsc_code || '');
  const [upiId, setUpiId] = useState(provider?.upi_id || '');
  const [payoutPreference, setPayoutPreference] = useState<'bank_transfer' | 'upi'>(
    provider?.payout_preference || 'bank_transfer'
  );
  const [street1, setStreet1] = useState('ParkXora Registered Parking Site');
  const [city, setCity] = useState('Bengaluru');
  const [stateName, setStateName] = useState('Karnataka');
  const [postalCode, setPostalCode] = useState('560001');
  const [tncAccepted, setTncAccepted] = useState(false);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (bankAccountNumber && confirmAccountNumber && bankAccountNumber !== confirmAccountNumber) {
      setErrorMsg('Bank account number and confirmation number do not match.');
      return;
    }

    setIsSubmitting(true);

    const formData = new FormData();
    formData.append('provider_type', providerType);
    formData.append('business_name', businessName);
    if (panNumber.trim()) formData.append('pan_number', panNumber);
    formData.append('gstin', gstin);
    formData.append('authority_evidence', authorityEvidence);
    formData.append('bank_name', bankName);
    if (bankAccountNumber.trim()) formData.append('bank_account_number', bankAccountNumber);
    formData.append('bank_account_holder', bankAccountHolder);
    formData.append('bank_ifsc_code', bankIfscCode);
    formData.append('upi_id', upiId);
    formData.append('payout_preference', payoutPreference);

    try {
      const res = await submitHostOnboardingKYCAction(formData);
      if (res.error) {
        setErrorMsg(res.error);
      } else {
        setSuccessMsg(
          'Your onboarding verification has been saved for compliance review. Complete Razorpay Route Linked Account registration below.'
        );
        router.refresh();
      }
    } catch {
      setErrorMsg('An unexpected error occurred during submission.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRouteOnboard = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!panNumber.trim() || !bankAccountNumber.trim() || !bankIfscCode.trim() || !businessName.trim()) {
      setErrorMsg('Legal business name, PAN, full bank account number, and IFSC code are required for Razorpay Route onboarding.');
      return;
    }
    if (!tncAccepted) {
      setErrorMsg('Please accept Razorpay Route linked account terms before registering.');
      return;
    }

    setRouteBusy(true);
    try {
      const res = await onboardOwnerRouteAccountAction({
        legalBusinessName: businessName.trim(),
        businessType: providerType === 'commercial_operator' ? 'private_limited' : 'individual',
        contactName: bankAccountHolder || profile?.full_name || businessName.trim(),
        email: profile?.email || 'owner@parkbnb.in',
        phone: profile?.phone || '9999999999',
        pan: panNumber.trim().toUpperCase(),
        gst: gstin.trim().toUpperCase() || undefined,
        bankAccountNumber: bankAccountNumber.trim(),
        bankIfsc: bankIfscCode.trim().toUpperCase(),
        beneficiaryName: bankAccountHolder.trim() || profile?.full_name || businessName.trim(),
        street1,
        city,
        state: stateName,
        postalCode,
        tncAccepted,
      });

      if (!('success' in res) || !res.success || res.error) {
        setErrorMsg(res.error || 'Razorpay Route Linked Account registration failed.');
      } else {
        setSuccessMsg(
          `Razorpay Route Linked Account registered (${('account' in res && res.account?.activation_status) || 'PENDING'}). Settlement releases unlock automatically after activation.`
        );
        router.refresh();
      }
    } finally {
      setRouteBusy(false);
    }
  };

  const handleSyncRoute = async () => {
    setRouteBusy(true);
    setErrorMsg(null);
    const res = await syncOwnerRouteAccountAction();
    setRouteBusy(false);
    if ('error' in res && res.error) setErrorMsg(res.error);
    else if ('account' in res) {
      setSuccessMsg(`Route status synced: ${res.account?.activation_status || 'NOT_STARTED'}`);
      router.refresh();
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-xl sm:text-2xl font-bold text-foreground">
          Parking Owner Onboarding &amp; Razorpay Route KYC
        </h1>
        <p className="text-xs sm:text-sm text-muted-foreground mt-1">
          Complete mandatory property verification and activate your Razorpay Route Linked Account for automatic booking settlements.
        </p>
      </div>

      {/* Verification Status Banner */}
      <div
        className={`rounded-card p-5 border flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
          status === 'approved'
            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
            : status === 'submitted' || status === 'under_review'
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : status === 'rejected'
                ? 'bg-red-50 border-red-200 text-red-900'
                : 'bg-surface-muted border-border text-foreground'
        }`}
      >
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            {status === 'approved' && <CheckCircle2 className="w-5 h-5 text-emerald-600" />}
            {(status === 'submitted' || status === 'under_review') && <Clock className="w-5 h-5 text-amber-600" />}
            {status === 'rejected' && <AlertTriangle className="w-5 h-5 text-red-600" />}
            {status === 'draft' && <Info className="w-5 h-5 text-primary" />}

            <span className="font-bold text-sm uppercase tracking-wide">
              Property Verification: {status.replace(/_/g, ' ')} • Route Linked Account:{' '}
              {routeAccount?.activation_status || 'NOT_STARTED'}
            </span>
          </div>

          <p className="text-xs leading-relaxed max-w-2xl">
            {routeAccount?.razorpay_linked_account_id
              ? `Linked Account ${routeAccount.razorpay_linked_account_id} (${routeAccount.activation_status}). `
              : 'No Razorpay Route Linked Account provisioned yet. '}
            {!routeEnabled &&
              'Note: Platform Razorpay Route live transfers are pending merchant approval; earnings remain safely recorded as pending.'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {routeAccount?.razorpay_linked_account_id && (
            <button
              type="button"
              onClick={handleSyncRoute}
              disabled={routeBusy}
              className="px-3.5 py-2 bg-white hover:bg-surface-muted border border-border rounded-control text-xs font-bold flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${routeBusy ? 'animate-spin' : ''}`} />
              <span>Sync Route</span>
            </button>
          )}
          {status === 'approved' && (
            <Link
              href="/host/spaces/new"
              className="px-4 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shadow-xs flex items-center gap-1.5"
            >
              <span>+ List New Space</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          )}
        </div>
      </div>

      {/* Verification Form */}
      <div className="bg-surface rounded-card p-6 border border-border shadow-xs space-y-6">
        {errorMsg && (
          <div className="p-3.5 bg-red-50 text-danger border border-red-200 rounded-control text-xs font-semibold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {successMsg && (
          <div className="p-3.5 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-control text-xs font-semibold flex items-center gap-2">
            <Check className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Section 1 */}
          <div className="space-y-4">
            <div className="flex items-center gap-2 border-b border-border pb-2.5">
              <Building className="w-4 h-4 text-primary" />
              <h2 className="text-sm font-bold text-foreground uppercase tracking-wider">
                1. Provider Entity &amp; Legal Authority
              </h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-foreground mb-1">Provider Type</label>
                <select
                  value={providerType}
                  onChange={(e) => setProviderType(e.target.value as any)}
                  className="w-full px-3.5 py-2.5 rounded-control border border-border bg-surface text-foreground text-xs"
                >
                  <option value="individual_residential">Individual / Residential Apartment Owner</option>
                  <option value="commercial_operator">Commercial Parking Lot / Mall Operator</option>
                  <option value="authorized_agent">Authorized Property Manager / Estate Agent</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-foreground mb-1">
                  Business / Building Legal Name
                </label>
                <input
                  type="text"
                  value={businessName}
                  onChange={(e) => setBusinessName(e.target.value)}
                  placeholder="E.g. Shivalik Heights Residents Association"
                  className="w-full px-3.5 py-2.5 rounded-control border border-border bg-surface text-foreground text-xs"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-foreground mb-1">
                Property Authority / Ownership Evidence Summary
              </label>
              <textarea
                rows={2}
                value={authorityEvidence}
                onChange={(e) => setAuthorityEvidence(e.target.value)}
                placeholder="Describe parking bay ownership / society NOC / commercial authorization..."
                className="w-full px-3.5 py-2.5 rounded-control border border-border bg-surface text-foreground text-xs"
              />
            </div>
          </div>

          {/* Section 2: Tax & Registered Address */}
          <div className="space-y-4">
            <div className="flex items-center gap-2 border-b border-border pb-2.5">
              <FileText className="w-4 h-4 text-primary" />
              <h2 className="text-sm font-bold text-foreground uppercase tracking-wider">
                2. Tax Identity &amp; Route Address
              </h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-foreground mb-1">
                  PAN Number {provider?.pan_number ? `(Saved: ${provider.pan_number})` : ''}
                </label>
                <input
                  type="password"
                  value={panNumber}
                  onChange={(e) => setPanNumber(e.target.value.toUpperCase())}
                  maxLength={10}
                  placeholder="Enter 10-character PAN (e.g. ABCDE1234F)"
                  className="w-full px-3.5 py-2.5 rounded-control border border-border bg-surface text-foreground text-xs font-mono uppercase"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-foreground mb-1">
                  GSTIN (Optional for Commercial Hosts)
                </label>
                <input
                  type="text"
                  value={gstin}
                  onChange={(e) => setGstin(e.target.value.toUpperCase())}
                  maxLength={15}
                  placeholder="e.g. 29ABCDE1234F1Z5"
                  className="w-full px-3.5 py-2.5 rounded-control border border-border bg-surface text-foreground text-xs font-mono uppercase"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-bold text-foreground mb-1">Street Address</label>
                <input
                  type="text"
                  value={street1}
                  onChange={(e) => setStreet1(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-control border border-border bg-surface text-foreground text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-foreground mb-1">City</label>
                <input
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-control border border-border bg-surface text-foreground text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-foreground mb-1">PIN Code</label>
                <input
                  type="text"
                  value={postalCode}
                  onChange={(e) => setPostalCode(e.target.value)}
                  maxLength={6}
                  className="w-full px-3.5 py-2.5 rounded-control border border-border bg-surface text-foreground text-xs font-mono"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-foreground mb-1">State</label>
              <input
                type="text"
                value={stateName}
                onChange={(e) => setStateName(e.target.value)}
                className="w-full sm:w-1/3 px-3.5 py-2.5 rounded-control border border-border bg-surface text-foreground text-xs"
              />
            </div>
          </div>

          {/* Section 3: Settlement Bank */}
          <div className="space-y-4">
            <div className="flex items-center gap-2 border-b border-border pb-2.5">
              <CreditCard className="w-4 h-4 text-primary" />
              <h2 className="text-sm font-bold text-foreground uppercase tracking-wider">
                3. Bank Settlement Account {provider?.bank_account_number ? `(${provider.bank_account_number})` : ''}
              </h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-foreground mb-1">Bank Name</label>
                <input
                  type="text"
                  value={bankName}
                  onChange={(e) => setBankName(e.target.value)}
                  placeholder="HDFC Bank, SBI, ICICI..."
                  className="w-full px-3.5 py-2.5 rounded-control border border-border bg-surface text-foreground text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-foreground mb-1">
                  Account Holder Legal Name
                </label>
                <input
                  type="text"
                  value={bankAccountHolder}
                  onChange={(e) => setBankAccountHolder(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-control border border-border bg-surface text-foreground text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-foreground mb-1">Bank Account Number</label>
                <input
                  type="password"
                  value={bankAccountNumber}
                  onChange={(e) => setBankAccountNumber(e.target.value)}
                  placeholder="Enter 9 to 18 digit account number"
                  className="w-full px-3.5 py-2.5 rounded-control border border-border bg-surface text-foreground text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-foreground mb-1">
                  Confirm Bank Account Number
                </label>
                <input
                  type="text"
                  value={confirmAccountNumber}
                  onChange={(e) => setConfirmAccountNumber(e.target.value)}
                  placeholder="Re-enter bank account number"
                  className="w-full px-3.5 py-2.5 rounded-control border border-border bg-surface text-foreground text-xs font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-foreground mb-1">Bank IFSC Code</label>
                <input
                  type="text"
                  value={bankIfscCode}
                  onChange={(e) => setBankIfscCode(e.target.value.toUpperCase())}
                  maxLength={11}
                  placeholder="e.g. HDFC0001234"
                  className="w-full px-3.5 py-2.5 rounded-control border border-border bg-surface text-foreground text-xs font-mono uppercase"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-foreground mb-1">UPI ID (Optional)</label>
                <input
                  type="text"
                  value={upiId}
                  onChange={(e) => setUpiId(e.target.value)}
                  placeholder="name@okhdfcbank"
                  className="w-full px-3.5 py-2.5 rounded-control border border-border bg-surface text-foreground text-xs"
                />
              </div>
            </div>

            <div className="flex items-center gap-4 text-xs">
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  checked={payoutPreference === 'bank_transfer'}
                  onChange={() => setPayoutPreference('bank_transfer')}
                />
                <span>Razorpay Route Bank Settlement</span>
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  checked={payoutPreference === 'upi'}
                  onChange={() => setPayoutPreference('upi')}
                />
                <span>UPI Reference</span>
              </label>
            </div>
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-control border border-border bg-surface-muted/50 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={tncAccepted}
              onChange={(e) => setTncAccepted(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              I accept the ParkXora Marketplace Agreement and Razorpay Route Linked Account Terms &amp; Conditions for automated booking settlement.
            </span>
          </label>

          <div className="pt-4 border-t border-border flex flex-wrap justify-end gap-3">
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2.5 bg-surface-muted hover:bg-border/60 text-foreground text-xs font-bold rounded-control border border-border transition-colors disabled:opacity-50"
            >
              {isSubmitting ? 'Saving Profile...' : 'Save Compliance Details'}
            </button>

            <button
              type="button"
              onClick={handleRouteOnboard}
              disabled={routeBusy}
              className="px-6 py-2.5 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shadow-xs flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>{routeBusy ? 'Registering with Route...' : 'Register Razorpay Route Account'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
