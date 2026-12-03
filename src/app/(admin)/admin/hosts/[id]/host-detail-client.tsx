'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Building2,
  Mail,
  Phone,
  ShieldCheck,
  ShieldAlert,
  Car,
  IndianRupee,
  Percent,
  Send,
  CreditCard,
  Calendar,
  MapPin,
  Power,
  CheckCircle2,
  AlertCircle,
  Bell,
  Loader2,
  User,
} from 'lucide-react';
import {
  Profile,
  ProviderProfile,
  ParkingSpace,
  Booking,
  FinancialLedgerEntry,
  SupportTicket,
  AuditLogEntry,
} from '@/types/database';
import {
  updateHostKYCAction,
  overrideHostCommissionAction,
  disburseHostPayoutAction,
  toggleSpaceActiveAction,
  adminSendDirectNotificationAction,
} from '@/server/actions/admin-actions';

export function HostDetailClient({
  profile,
  initialProvider,
  initialSpaces,
  bookings,
  ledger,
  relatedTickets,
  auditLogs,
  defaultCommissionRate,
  initialUnpaidBalance,
  initialTotalEarnings,
}: {
  profile: Profile;
  initialProvider: ProviderProfile;
  initialSpaces: ParkingSpace[];
  bookings: Booking[];
  ledger: FinancialLedgerEntry[];
  relatedTickets: SupportTicket[];
  auditLogs: AuditLogEntry[];
  defaultCommissionRate: number;
  initialUnpaidBalance: number;
  initialTotalEarnings: number;
}) {
  const router = useRouter();
  const [provider, setProvider] = useState<ProviderProfile>(initialProvider);
  const [spaces, setSpaces] = useState<ParkingSpace[]>(initialSpaces);
  const [unpaidBalance, setUnpaidBalance] = useState<number>(initialUnpaidBalance);

  const effectiveRate = provider.commission_rate ?? defaultCommissionRate;
  const [commissionPct, setCommissionPct] = useState<number>(Math.round(effectiveRate * 1000) / 10);
  const [payoutAmount, setPayoutAmount] = useState<number>(initialUnpaidBalance);
  const [payoutMethod, setPayoutMethod] = useState<'NEFT' | 'IMPS' | 'UPI'>('NEFT');

  const [alertTitle, setAlertTitle] = useState('');
  const [alertMessage, setAlertMessage] = useState('');

  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const eligibleBookings = bookings.filter(
    (b) => b.status === 'confirmed' || b.status === 'active' || b.status === 'completed'
  );
  const adminCommissionGenerated = eligibleBookings.reduce(
    (s, b) => s + Number(b.platform_fee || 0) + Number(b.tax_amount || 0),
    0
  );
  const grossBookingVolume = eligibleBookings.reduce((s, b) => s + Number(b.total_amount || 0), 0);

  async function handleKYC(nextStatus: 'approved' | 'suspended') {
    setBusy('kyc');
    setFeedback(null);
    const res = await updateHostKYCAction({
      hostId: provider.id,
      status: nextStatus,
      reason: nextStatus === 'approved' ? 'KYC approved via Host Detail Console' : 'Host suspended via Host Detail Console',
    });
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else {
      setProvider((p) => ({ ...p, verification_status: nextStatus }));
      setFeedback({ type: 'success', text: `Host verification status set to ${nextStatus}.` });
      router.refresh();
    }
    setBusy(null);
  }

  async function handleSaveCommission(e: React.FormEvent) {
    e.preventDefault();
    setBusy('comm');
    setFeedback(null);
    const res = await overrideHostCommissionAction({
      hostId: provider.id,
      customRate: commissionPct / 100,
    });
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else {
      setProvider((p) => ({ ...p, commission_rate: commissionPct / 100 }));
      setFeedback({
        type: 'success',
        text: `Admin commission rate set to ${commissionPct}% for this owner (future bookings will route ${commissionPct}% + GST to Admin account).`,
      });
      router.refresh();
    }
    setBusy(null);
  }

  async function handleDisburse(e: React.FormEvent) {
    e.preventDefault();
    if (payoutAmount <= 0) return;
    setBusy('payout');
    setFeedback(null);
    const res = await disburseHostPayoutAction({
      hostId: provider.id,
      amount: payoutAmount,
      paymentMethod: payoutMethod,
    });
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else {
      setUnpaidBalance((prev) => Math.max(0, Math.round((prev - payoutAmount) * 100) / 100));
      setFeedback({ type: 'success', text: `Payout of ₹${payoutAmount.toFixed(2)} processed (${res.reference}).` });
      router.refresh();
    }
    setBusy(null);
  }

  async function handleToggleSpace(spaceId: string) {
    setBusy(`space:${spaceId}`);
    const res = await toggleSpaceActiveAction(spaceId);
    if (res.success) {
      setSpaces((prev) =>
        prev.map((s) =>
          s.id === spaceId ? { ...s, is_active: res.is_active, status: (res as any).status || s.status } : s
        )
      );
      router.refresh();
    }
    setBusy(null);
  }

  async function handleSendAlert(e: React.FormEvent) {
    e.preventDefault();
    if (!alertTitle.trim() || !alertMessage.trim()) return;
    setBusy('alert');
    const res = await adminSendDirectNotificationAction({
      userId: profile.id,
      recipientRole: 'provider',
      title: alertTitle.trim(),
      message: alertMessage.trim(),
    });
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else {
      setAlertTitle('');
      setAlertMessage('');
      setFeedback({ type: 'success', text: 'Direct notice sent to Owner via In-App Realtime & FCM.' });
    }
    setBusy(null);
  }

  return (
    <div className="space-y-6 max-w-7xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-5">
        <div className="space-y-1">
          <Link href="/admin/hosts" className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400 hover:underline">
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Owners &amp; Hosts Directory</span>
          </Link>
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <h1 className="text-2xl font-black text-white">{provider.business_name || profile.full_name}</h1>
            <span className="font-mono text-xs font-bold px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
              {provider.owner_public_id || provider.id.slice(0, 12)}
            </span>
            <span className="text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full bg-slate-800 text-slate-300">
              {provider.verification_status}
            </span>
          </div>
          <p className="text-xs text-slate-400 font-mono">
            Owner: <span className="text-white">{profile.full_name}</span> • Email:{' '}
            <span className="text-white">{profile.email || 'None'}</span> • Mobile:{' '}
            <span className="text-white">{profile.phone || 'None'}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/admin/users/${profile.id}`}
            className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5"
          >
            <User className="w-3.5 h-3.5 text-cyan-400" />
            <span>Open User Identity File</span>
          </Link>
          {provider.verification_status !== 'approved' ? (
            <button
              type="button"
              disabled={busy === 'kyc'}
              onClick={() => handleKYC('approved')}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
            >
              Approve KYC
            </button>
          ) : (
            <button
              type="button"
              disabled={busy === 'kyc'}
              onClick={() => handleKYC('suspended')}
              className="px-4 py-2 rounded-xl bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border border-rose-500/40 text-xs font-bold"
            >
              Suspend Owner
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl text-xs font-semibold flex items-center gap-2 border ${
            feedback.type === 'success'
              ? 'bg-emerald-950/60 border-emerald-800 text-emerald-300'
              : 'bg-rose-950/60 border-rose-800 text-rose-300'
          }`}
        >
          {feedback.type === 'success' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3.5">
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <span className="text-[11px] text-slate-400">Gross Volume</span>
          <p className="text-xl font-black text-white font-mono mt-1">₹{grossBookingVolume.toFixed(2)}</p>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <span className="text-[11px] text-slate-400">Admin Commission Generated</span>
          <p className="text-xl font-black text-purple-300 font-mono mt-1">₹{adminCommissionGenerated.toFixed(2)}</p>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <span className="text-[11px] text-slate-400">Host Net Earnings</span>
          <p className="text-xl font-black text-emerald-300 font-mono mt-1">₹{initialTotalEarnings.toFixed(2)}</p>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <span className="text-[11px] text-slate-400">Unpaid Escrow Due</span>
          <p className="text-xl font-black text-amber-300 font-mono mt-1">₹{unpaidBalance.toFixed(2)}</p>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <span className="text-[11px] text-slate-400">Admin Commission Rate</span>
          <p className="text-xl font-black text-cyan-300 font-mono mt-1">{(effectiveRate * 100).toFixed(1)}%</p>
        </div>
      </div>

      {/* KYC / Banking + Commission Override + Payout Disbursement */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 text-xs">
        {/* Full Unmasked KYC & Banking */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-emerald-400" />
            <span>Unmasked KYC &amp; Bank Account Details</span>
          </h2>
          <div className="grid grid-cols-2 gap-3 bg-slate-950 p-3.5 rounded-xl border border-slate-800">
            <div>
              <span className="text-[10px] text-slate-500 block">Owner Type</span>
              <span className="text-white capitalize">{provider.provider_type.replace(/_/g, ' ')}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 block">PAN / GSTIN</span>
              <span className="font-mono text-white">{provider.pan_number || 'N/A'} / {provider.gstin || 'N/A'}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 block">Bank Name</span>
              <span className="text-white">{provider.bank_name || 'Not set'}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 block">Beneficiary Name</span>
              <span className="text-white">{provider.bank_account_holder || 'Not set'}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 block">Full Account Number</span>
              <span className="font-mono font-bold text-cyan-300">{provider.bank_account_number || 'Not set'}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 block">IFSC Code</span>
              <span className="font-mono text-white">{provider.bank_ifsc_code || 'Not set'}</span>
            </div>
            <div className="col-span-2">
              <span className="text-[10px] text-slate-500 block">UPI VPA</span>
              <span className="font-mono text-emerald-400">{provider.upi_id || 'Not set'}</span>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-[11px] text-slate-400 space-y-1">
            <div className="font-bold text-slate-200">Overstay Policy Configuration:</div>
            <div>Grace: {provider.overstay_grace_minutes ?? 10}m • Overstay Multiplier: {provider.overstay_hourly_multiplier ?? 1.5}x</div>
            <div>Restriction Status: <span className="text-amber-300 uppercase font-bold">{provider.booking_restriction_status || 'none'}</span></div>
          </div>
        </div>

        {/* Admin Decided Commission & Host Payout Controls */}
        <div className="space-y-4">
          <form onSubmit={handleSaveCommission} className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Percent className="w-4 h-4 text-purple-400" />
              <span>Admin Decided Host Commission %</span>
            </h3>
            <p className="text-[11px] text-slate-400">
              Platform default is {(defaultCommissionRate * 100).toFixed(1)}%. Override this owner&apos;s commission rate collected directly into the Admin Account.
            </p>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={0}
                max={50}
                step={0.5}
                value={commissionPct}
                onChange={(e) => setCommissionPct(Number(e.target.value))}
                className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
              />
              <button
                type="submit"
                disabled={busy === 'comm'}
                className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-bold"
              >
                {busy === 'comm' ? 'Saving...' : 'Save Rate'}
              </button>
            </div>
          </form>

          <form onSubmit={handleDisburse} className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Send className="w-4 h-4 text-emerald-400" />
              <span>Disburse Host Escrow Balance</span>
            </h3>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                step="0.01"
                value={payoutAmount}
                onChange={(e) => setPayoutAmount(Number(e.target.value))}
                className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
              />
              <select
                value={payoutMethod}
                onChange={(e) => setPayoutMethod(e.target.value as any)}
                className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              >
                <option value="NEFT">NEFT</option>
                <option value="IMPS">IMPS</option>
                <option value="UPI">UPI</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={busy === 'payout' || payoutAmount <= 0}
              className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold disabled:opacity-40"
            >
              {busy === 'payout' ? 'Processing...' : `Disburse ₹${payoutAmount.toFixed(2)}`}
            </button>
          </form>
        </div>

        {/* Direct Owner Notification */}
        <form onSubmit={handleSendAlert} className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Bell className="w-4 h-4 text-amber-400" />
            <span>Send Alert to Owner</span>
          </h3>
          <input
            type="text"
            value={alertTitle}
            onChange={(e) => setAlertTitle(e.target.value)}
            placeholder="Alert title (e.g. KYC Document Verification)"
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
          />
          <textarea
            rows={4}
            value={alertMessage}
            onChange={(e) => setAlertMessage(e.target.value)}
            placeholder="Message delivered via In-App Realtime + Firebase FCM..."
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
          />
          <button
            type="submit"
            disabled={busy === 'alert' || !alertTitle.trim() || !alertMessage.trim()}
            className="w-full py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-bold disabled:opacity-40"
          >
            Send Owner Alert
          </button>
        </form>
      </div>

      {/* Host Spaces Grid (Click Box to Open /admin/listings/[id]) */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Car className="w-4 h-4 text-cyan-400" />
            <span>Owner&apos;s Parking Spaces ({spaces.length}) — Click any Space Box to Inspect</span>
          </h2>
        </div>

        {spaces.length === 0 ? (
          <p className="text-xs text-slate-500">No parking spaces created by this owner yet.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {spaces.map((s) => (
              <div
                key={s.id}
                onClick={() => router.push(`/admin/listings/${s.id}`)}
                className="cursor-pointer bg-slate-950 border border-slate-800 hover:border-cyan-500/60 rounded-xl p-4 space-y-3 transition-all"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] font-bold text-slate-400">
                    {s.space_public_id || s.identifier}
                  </span>
                  <span
                    className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                      s.is_active && s.status === 'approved'
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-amber-500/20 text-amber-300'
                    }`}
                  >
                    {s.is_active ? s.status : 'Paused'}
                  </span>
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">{s.title}</h3>
                  <p className="text-[11px] text-slate-400 flex items-center gap-1 mt-0.5">
                    <MapPin className="w-3 h-3" />
                    <span>{[s.property?.area, s.property?.city].filter(Boolean).join(', ') || 'Location set'}</span>
                  </p>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-slate-800 text-xs">
                  <span className="font-mono font-bold text-emerald-400">₹{s.hourly_rate}/hr</span>
                  <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                    <Link href={`/admin/listings/${s.id}`} className="text-cyan-400 font-semibold hover:underline">
                      Open Box →
                    </Link>
                    <button
                      type="button"
                      disabled={busy === `space:${s.id}`}
                      onClick={() => handleToggleSpace(s.id)}
                      className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200"
                    >
                      {s.is_active ? 'Pause' : 'Activate'}
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Host Bookings & Ledger */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
          <h3 className="text-sm font-bold text-white">Recent Space Bookings ({bookings.length})</h3>
          {bookings.length === 0 ? (
            <p className="text-slate-500">No bookings yet.</p>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {bookings.slice(0, 20).map((b) => (
                <div key={b.id} className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between">
                  <div>
                    <div className="font-mono font-bold text-cyan-300">{b.booking_reference} • {b.status}</div>
                    <div className="text-slate-300">
                      Driver:{' '}
                      <Link href={`/admin/users/${b.customer_id}`} className="font-semibold text-white hover:underline">
                        {b.customer?.full_name || b.customer_public_id || b.customer_id}
                      </Link>{' '}
                      ({b.customer?.phone || b.customer?.email || 'No contact'})
                    </div>
                  </div>
                  <div className="text-right font-mono">
                    <div className="font-bold text-white">₹{Number(b.total_amount).toFixed(2)}</div>
                    <div className="text-[10px] text-purple-300">Admin: ₹{(Number(b.platform_fee || 0) + Number(b.tax_amount || 0)).toFixed(2)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
          <h3 className="text-sm font-bold text-white">Escrow Ledger &amp; Audit Events ({ledger.length + auditLogs.length})</h3>
          <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
            {ledger.slice(0, 15).map((e) => (
              <div key={e.id} className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between">
                <div>
                  <span className="font-mono font-bold text-emerald-300">{e.entry_type}</span>
                  <div className="text-[11px] text-slate-400">{e.description}</div>
                </div>
                <span className="font-mono font-bold text-white">₹{Number(e.amount).toFixed(2)}</span>
              </div>
            ))}
            {auditLogs.slice(0, 10).map((a) => (
              <div key={a.id} className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <span className="font-mono font-bold text-cyan-300">{a.action}</span>
                <div className="text-[11px] text-slate-400">{a.details}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
