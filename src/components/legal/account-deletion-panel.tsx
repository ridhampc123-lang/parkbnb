'use client';

import { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import {
  Trash2,
  AlertTriangle,
  ShieldCheck,
  FileText,
  Clock,
  CheckCircle2,
  XCircle,
  Loader2,
  Lock,
  LifeBuoy,
  RefreshCcw,
} from 'lucide-react';
import {
  getMyDeletionPortalDataAction,
  submitAccountDeletionRequestAction,
} from '@/server/actions/legal-actions';
import { sendOtpAction } from '@/server/actions/otp-actions';
import {
  AccountDeletionObligationsSnapshot,
  AccountDeletionRequest,
  LegalAcceptance,
} from '@/types/database';

interface AccountDeletionPanelProps {
  role: 'customer' | 'provider';
  userPhone?: string | null;
}

export function AccountDeletionPanel({ role, userPhone }: AccountDeletionPanelProps) {
  const [loading, setLoading] = useState(true);
  const [obligations, setObligations] = useState<AccountDeletionObligationsSnapshot | null>(null);
  const [requests, setRequests] = useState<AccountDeletionRequest[]>([]);
  const [acceptances, setAcceptances] = useState<LegalAcceptance[]>([]);
  const [hasPasswordSet, setHasPasswordSet] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Modal / Form State
  const [showModal, setShowModal] = useState(false);
  const [reason, setReason] = useState('');
  const [confirmationText, setConfirmationText] = useState('');
  const [ackChecked, setAckChecked] = useState(false);
  const [password, setPassword] = useState('');
  const [authMethod, setAuthMethod] = useState<'password' | 'otp'>('password');
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [devOtp, setDevOtp] = useState<string | null>(null);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await getMyDeletionPortalDataAction();
      if (res.error) {
        setLoadError(res.error);
      } else {
        setObligations(res.obligations || null);
        setRequests(res.requests || []);
        setAcceptances(res.acceptances || []);
        const pwdSet = Boolean(res.hasPasswordSet);
        setHasPasswordSet(pwdSet);
        if (!pwdSet && userPhone) {
          setAuthMethod('otp');
        }
      }
    } catch {
      setLoadError('Unable to load account compliance status.');
    } finally {
      setLoading(false);
    }
  }, [userPhone]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeRequest = requests.find((r) =>
    ['pending', 'under_review', 'approved', 'processing'].includes(r.status)
  );

  async function handleSendOtp() {
    if (!userPhone) return;
    setSendingOtp(true);
    setSubmitError(null);
    try {
      const res = await sendOtpAction(userPhone);
      if (res.error) {
        setSubmitError(res.error);
      } else {
        setOtpSent(true);
        setDevOtp(res.devCode || null);
      }
    } catch {
      setSubmitError('Failed to send OTP for re-authentication.');
    } finally {
      setSendingOtp(false);
    }
  }

  async function handleSubmitDeletion(e: React.FormEvent) {
    e.preventDefault();
    setSubmitError(null);

    if (!ackChecked) {
      setSubmitError('Please confirm that you understand the consequences of account deletion.');
      return;
    }
    if (confirmationText.trim().toUpperCase() !== 'DELETE MY ACCOUNT') {
      setSubmitError('Please type DELETE MY ACCOUNT exactly to confirm.');
      return;
    }
    if (reason.trim().length < 10) {
      setSubmitError('Please provide a reason of at least 10 characters.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitAccountDeletionRequestAction({
        reason,
        confirmationText,
        password: authMethod === 'password' ? password : undefined,
        otpCode: authMethod === 'otp' ? otpCode : undefined,
      });

      if (res.error) {
        setSubmitError(res.error);
      } else {
        setSubmitSuccess(res.message || 'Deletion request submitted successfully.');
        setShowModal(false);
        setReason('');
        setConfirmationText('');
        setPassword('');
        setOtpCode('');
        setAckChecked(false);
        await loadData();
      }
    } catch (err: any) {
      setSubmitError(err?.message || 'Unable to submit deletion request.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div id="delete-account" className="space-y-6 scroll-mt-24">
      {/* Legal Documents & Consent Records */}
      <div className="bg-surface rounded-card p-5 sm:p-6 border border-border shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-border pb-3">
          <div>
            <h3 className="text-sm font-bold text-foreground uppercase tracking-wider flex items-center gap-2">
              <FileText className="w-4 h-4 text-primary" />
              <span>Legal Policies &amp; Consent History</span>
            </h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Immutable record of legal policies and versions you have accepted.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 text-[11px] font-semibold">
            <Link href="/privacy-policy" className="text-primary hover:underline">
              Privacy Policy
            </Link>
            <span className="text-muted-foreground">•</span>
            <Link href="/terms-and-conditions" className="text-primary hover:underline">
              Terms
            </Link>
            <span className="text-muted-foreground">•</span>
            <Link href="/data-deletion" className="text-primary hover:underline">
              Data Deletion Policy
            </Link>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground py-2">
            <Loader2 className="w-4 h-4 animate-spin text-primary" />
            <span>Loading legal consent records...</span>
          </div>
        ) : acceptances.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No historical consent records logged yet on this account.
          </p>
        ) : (
          <div className="divide-y divide-border text-xs max-h-56 overflow-y-auto">
            {acceptances.slice(0, 10).map((acc) => (
              <div key={acc.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-foreground capitalize">
                    {acc.document_type.replace(/_/g, ' ')}
                  </span>
                  <span className="ml-2 font-mono text-[11px] px-1.5 py-0.5 rounded bg-surface-muted border border-border">
                    {acc.document_version}
                  </span>
                  <span className="ml-2 text-[11px] text-muted-foreground capitalize">
                    ({acc.acceptance_context.replace(/_/g, ' ')})
                  </span>
                </div>
                <span className="text-[11px] text-muted-foreground font-mono">
                  {new Date(acc.accepted_at).toLocaleString('en-IN')}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Account Deletion & Data Erasure Section */}
      <div className="bg-rose-50/60 rounded-card p-5 sm:p-6 border border-rose-200 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-1.5">
            <h3 className="text-sm font-bold text-rose-950 flex items-center gap-2">
              <Trash2 className="w-4 h-4 text-rose-600 shrink-0" />
              <span>
                {role === 'provider'
                  ? 'Delete Parking Owner Account & Deactivate Listings'
                  : 'Delete Account & Request Data Erasure'}
              </span>
            </h3>
            <p className="text-xs text-rose-900/90 max-w-2xl leading-relaxed">
              {role === 'provider'
                ? 'Before an owner account can be finalized for deletion, active listings must be deactivated and all upcoming bookings, unresolved cancellations, disputes, and pending escrow payouts must be settled. Confirmed customer bookings are never silently cancelled.'
                : 'Submitting a deletion request initiates review under ParkBnB’s Data Deletion Policy and the DPDP Act, 2023. Upon approval, your account access is revoked and eligible personal identifiers are deleted or anonymized.'}
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              setSubmitError(null);
              setShowModal(true);
            }}
            disabled={loading || Boolean(activeRequest)}
            className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-control transition-colors shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {activeRequest ? 'Deletion Request Active' : 'Delete Account'}
          </button>
        </div>

        {submitSuccess && (
          <div className="p-3 rounded-control bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <span>{submitSuccess}</span>
          </div>
        )}

        {loadError && (
          <div className="p-3 rounded-control bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{loadError}</span>
          </div>
        )}

        {/* Pre-Deletion Obligations & Retention Summary */}
        {obligations && (
          <div className="bg-white rounded-control border border-rose-200/80 p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-bold text-foreground">Account Obligations &amp; Retention Check</span>
              <button
                type="button"
                onClick={() => void loadData()}
                className="text-[11px] text-primary font-semibold hover:underline inline-flex items-center gap-1"
              >
                <RefreshCcw className="w-3 h-3" />
                <span>Refresh</span>
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
              <div className="p-2 rounded bg-surface-muted border border-border">
                <span className="text-muted-foreground block">Active Bookings</span>
                <strong className="font-mono text-foreground">{obligations.activeBookingsCount}</strong>
              </div>
              <div className="p-2 rounded bg-surface-muted border border-border">
                <span className="text-muted-foreground block">Open Cancellations</span>
                <strong className="font-mono text-foreground">{obligations.unresolvedCancellationsCount}</strong>
              </div>
              <div className="p-2 rounded bg-surface-muted border border-border">
                <span className="text-muted-foreground block">Open Disputes</span>
                <strong className="font-mono text-foreground">{obligations.openDisputesCount}</strong>
              </div>
              {role === 'provider' ? (
                <div className="p-2 rounded bg-surface-muted border border-border">
                  <span className="text-muted-foreground block">Pending Payout / Listings</span>
                  <strong className="font-mono text-foreground">
                    ₹{obligations.outstandingOwnerPayoutInr.toFixed(0)} • {obligations.activeListingsCount} spot(s)
                  </strong>
                </div>
              ) : (
                <div className="p-2 rounded bg-surface-muted border border-border">
                  <span className="text-muted-foreground block">Historical Payments</span>
                  <strong className="font-mono text-foreground">{obligations.historicalPaymentsCount}</strong>
                </div>
              )}
            </div>

            {obligations.hasBlockingObligations ? (
              <div className="p-3 rounded bg-amber-50 border border-amber-200 text-amber-950 space-y-1">
                <strong className="font-bold block">Active Obligations Detected (Must Be Resolved Before Final Erasure)</strong>
                <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                  {obligations.blockingReasons.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
                <p className="text-[11px] text-amber-900 pt-1">
                  You may still submit a deletion request, which will remain pending review until these obligations are resolved.
                </p>
              </div>
            ) : (
              <div className="p-2.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px] flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>No active bookings, unresolved disputes, or pending payouts block review.</span>
              </div>
            )}

            {obligations.retentionRequired && (
              <div className="p-3 rounded bg-slate-50 border border-slate-200 text-slate-800 text-[11px] space-y-1">
                <strong className="font-bold block">Statutory Retention Notice</strong>
                <p>
                  Because this account has historical booking or Razorpay payment records, financial,
                  tax, and consent records will be retained in restricted, anonymized form per Indian
                  law while your personal identifiers and login access are removed.
                </p>
              </div>
            )}
          </div>
        )}

        {/* User's Deletion Request History */}
        {requests.length > 0 && (
          <div className="bg-white rounded-control border border-rose-200/80 p-4 space-y-2.5 text-xs">
            <div className="font-bold text-foreground">Your Deletion Request Status</div>
            <div className="divide-y divide-border">
              {requests.map((req) => (
                <div key={req.id} className="py-2.5 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-foreground">
                        {req.request_reference}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          req.status === 'completed'
                            ? 'bg-emerald-100 text-emerald-800'
                            : req.status === 'rejected'
                              ? 'bg-red-100 text-red-800'
                              : req.status === 'approved' || req.status === 'processing'
                                ? 'bg-blue-100 text-blue-800'
                                : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {req.status === 'rejected' ? (
                          <span className="inline-flex items-center gap-1">
                            <XCircle className="w-3 h-3" /> Rejected
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3 h-3" /> {req.status.replace(/_/g, ' ')}
                          </span>
                        )}
                      </span>
                    </div>
                    <span className="text-[11px] text-muted-foreground font-mono">
                      Requested: {new Date(req.requested_at).toLocaleString('en-IN')}
                    </span>
                  </div>

                  {req.rejection_reason && (
                    <p className="text-[11px] text-red-700 bg-red-50 border border-red-200 p-2 rounded">
                      <strong>Review Decision:</strong> {req.rejection_reason}
                    </p>
                  )}

                  {req.retention_reason && (
                    <p className="text-[11px] text-muted-foreground">
                      <strong>Retention Basis:</strong> {req.retention_reason}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="text-[11px] text-rose-900/80 flex flex-wrap items-center gap-3 pt-1">
          <Link href="/data-deletion" className="font-bold underline hover:text-rose-950">
            Read Data Deletion Policy
          </Link>
          <span>•</span>
          <Link
            href="/contact?category=privacy_deletion"
            className="font-semibold underline hover:text-rose-950 inline-flex items-center gap-1"
          >
            <LifeBuoy className="w-3 h-3" />
            <span>Need help from Privacy Support?</span>
          </Link>
        </div>
      </div>

      {/* Confirmation & Re-Authentication Modal */}
      {showModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-surface rounded-card p-6 max-w-lg w-full border border-border shadow-xl space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 border-b border-border pb-3">
              <div>
                <h3 className="text-base font-bold text-rose-700 flex items-center gap-2">
                  <AlertTriangle className="w-5 h-5 shrink-0" />
                  <span>Confirm Account Deletion Request</span>
                </h3>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Re-authentication and explicit confirmation are required.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="text-xs font-semibold text-muted-foreground hover:text-foreground"
              >
                Close
              </button>
            </div>

            <div className="p-3 rounded-control bg-amber-50 border border-amber-200 text-amber-950 text-[11px] space-y-1">
              <strong className="font-bold block">Consequences of Account Deletion:</strong>
              <ul className="list-disc pl-4 space-y-0.5">
                <li>Your ParkBnB account access and active sessions will be permanently revoked once processed.</li>
                <li>
                  {role === 'provider'
                    ? 'Your parking spaces will be deactivated; pending bookings, cancellations, disputes, and payouts must settle first.'
                    : 'Active bookings, overdue checkouts, or open disputes must conclude before final processing.'}
                </li>
                <li>Payment transaction, tax ledger, and consent records are retained under restricted access where legally required.</li>
              </ul>
            </div>

            {submitError && (
              <div className="p-3 rounded-control bg-red-50 border border-red-200 text-red-800 text-xs">
                {submitError}
              </div>
            )}

            <form onSubmit={handleSubmitDeletion} className="space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-foreground mb-1">
                  Reason for deletion <span className="text-danger">*</span>
                </label>
                <textarea
                  rows={3}
                  required
                  minLength={10}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Tell us why you wish to delete your account (min 10 characters)..."
                  className="w-full px-3 py-2 rounded-control border border-border bg-surface-muted text-foreground"
                />
              </div>

              {/* Re-authentication section */}
              <div className="p-3 rounded-control border border-border bg-surface-muted/60 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-foreground flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-primary" />
                    <span>Verify Identity (Re-Authentication)</span>
                  </span>
                  {hasPasswordSet && userPhone && (
                    <div className="flex gap-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setAuthMethod('password')}
                        className={`px-2 py-0.5 rounded ${
                          authMethod === 'password'
                            ? 'bg-primary text-white font-bold'
                            : 'bg-white border border-border text-muted-foreground'
                        }`}
                      >
                        Password
                      </button>
                      <button
                        type="button"
                        onClick={() => setAuthMethod('otp')}
                        className={`px-2 py-0.5 rounded ${
                          authMethod === 'otp'
                            ? 'bg-primary text-white font-bold'
                            : 'bg-white border border-border text-muted-foreground'
                        }`}
                      >
                        Mobile OTP
                      </button>
                    </div>
                  )}
                </div>

                {authMethod === 'password' && hasPasswordSet ? (
                  <div>
                    <label className="block text-[11px] font-semibold text-foreground mb-1">
                      Current Account Password
                    </label>
                    <input
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full px-3 py-2 rounded-control border border-border bg-surface text-foreground"
                    />
                  </div>
                ) : userPhone ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-muted-foreground">
                        Verify OTP on +91 {userPhone.slice(-10)}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleSendOtp()}
                        disabled={sendingOtp}
                        className="px-3 py-1 bg-primary text-white rounded-control font-semibold text-[11px]"
                      >
                        {sendingOtp ? 'Sending...' : otpSent ? 'Resend OTP' : 'Send OTP'}
                      </button>
                    </div>
                    {devOtp && (
                      <div className="p-2 rounded bg-blue-50 border border-blue-200 text-blue-900 font-mono text-[11px] flex justify-between">
                        <span>Dev OTP: {devOtp}</span>
                        <button
                          type="button"
                          onClick={() => setOtpCode(devOtp)}
                          className="underline font-bold"
                        >
                          Fill
                        </button>
                      </div>
                    )}
                    <input
                      type="text"
                      required
                      maxLength={6}
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="Enter 6-digit OTP"
                      className="w-full px-3 py-2 rounded-control border border-border bg-surface text-foreground font-mono"
                    />
                  </div>
                ) : (
                  <p className="text-[11px] text-muted-foreground">
                    Active authenticated session will be recorded for this request.
                  </p>
                )}
              </div>

              <div>
                <label className="block font-semibold text-foreground mb-1">
                  Type <span className="font-mono text-rose-700">DELETE MY ACCOUNT</span> to confirm
                </label>
                <input
                  type="text"
                  required
                  value={confirmationText}
                  onChange={(e) => setConfirmationText(e.target.value)}
                  placeholder="DELETE MY ACCOUNT"
                  className="w-full px-3 py-2 rounded-control border border-border bg-surface-muted text-foreground font-mono"
                />
              </div>

              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={ackChecked}
                  onChange={(e) => setAckChecked(e.target.checked)}
                  className="mt-0.5 rounded border-border text-rose-600 focus:ring-rose-500"
                />
                <span className="text-[11px] text-foreground leading-snug">
                  I explicitly request account deletion under ParkBnB&apos;s{' '}
                  <Link href="/data-deletion" target="_blank" className="text-primary underline">
                    Data Deletion Policy
                  </Link>{' '}
                  and understand that financial/tax records may be retained in anonymized form.
                </span>
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 border border-border text-foreground rounded-control font-semibold hover:bg-surface-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || !ackChecked}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-control font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Submit Deletion Request</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
