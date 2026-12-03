'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  User,
  Mail,
  Phone,
  Car,
  Calendar,
  IndianRupee,
  ShieldCheck,
  ShieldAlert,
  LifeBuoy,
  Bell,
  History,
  Save,
  Send,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Building2,
  RotateCcw,
  UserCog,
} from 'lucide-react';
import {
  Profile,
  CustomerVehicle,
  Booking,
  SupportTicket,
  CancellationRequest,
  RefundEntity,
  NotificationRecord,
  NotificationDevice,
  AuditLogEntry,
  UserRole,
} from '@/types/database';
import {
  toggleUserStatusAction,
  updateUserRoleAction,
  adminUpdateProfileDetailsAction,
  adminRespondToIssueAction,
  adminSendDirectNotificationAction,
  resolveDisputeAction,
} from '@/server/actions/admin-actions';

export function UserDetailClient({
  initialProfile,
  vehicles,
  bookings,
  initialTickets,
  cancelRequests,
  refunds,
  notifications,
  devices,
  auditLogs,
  isAlsoProvider,
}: {
  initialProfile: Profile;
  vehicles: CustomerVehicle[];
  bookings: Booking[];
  initialTickets: SupportTicket[];
  cancelRequests: CancellationRequest[];
  refunds: RefundEntity[];
  notifications: NotificationRecord[];
  devices: NotificationDevice[];
  auditLogs: AuditLogEntry[];
  isAlsoProvider: boolean;
}) {
  const router = useRouter();
  const [profile, setProfile] = useState<Profile>(initialProfile);
  const [tickets, setTickets] = useState<SupportTicket[]>(initialTickets);
  const [activeTab, setActiveTab] = useState<'bookings' | 'issues' | 'financials' | 'activity'>('bookings');

  // Editable Profile Controls
  const [fullName, setFullName] = useState(profile.full_name || '');
  const [email, setEmail] = useState(profile.email || '');
  const [phone, setPhone] = useState(profile.phone || '');
  const [phoneVerified, setPhoneVerified] = useState(Boolean(profile.phone_verified));
  const [riskScore, setRiskScore] = useState<number>(Number(profile.risk_score || 0));
  const [selectedRole, setSelectedRole] = useState<UserRole>(profile.role);

  // Direct Alert Form
  const [alertTitle, setAlertTitle] = useState('');
  const [alertMessage, setAlertMessage] = useState('');

  // Support Issue Reply
  const [replyTexts, setReplyTexts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const lifetimeSpend = bookings
    .filter((b) => b.status === 'confirmed' || b.status === 'active' || b.status === 'completed')
    .reduce((sum, b) => sum + Number(b.total_amount || 0), 0);

  const totalRefunded = refunds
    .filter((r) => r.status === 'completed')
    .reduce((sum, r) => sum + Number(r.approved_amount ?? r.requested_amount ?? 0), 0);

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setBusy('profile');
    setFeedback(null);
    const res = await adminUpdateProfileDetailsAction({
      userId: profile.id,
      fullName,
      email: email || null,
      phone: phone || null,
      phoneVerified,
      riskScore,
    });
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else if (res.profile) {
      setProfile(res.profile);
      setFeedback({ type: 'success', text: 'Customer profile details updated & audited.' });
      router.refresh();
    }
    setBusy(null);
  }

  async function handleRoleChange() {
    if (selectedRole === profile.role) return;
    setBusy('role');
    setFeedback(null);
    const res = await updateUserRoleAction({
      userId: profile.id,
      role: selectedRole,
      reason: 'Updated from Admin Customer Detail Console',
    });
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else {
      setProfile((p) => ({ ...p, role: selectedRole }));
      setFeedback({ type: 'success', text: `Role changed to ${selectedRole}.` });
      router.refresh();
    }
    setBusy(null);
  }

  async function handleToggleSuspend() {
    const nextStatus = profile.status === 'suspended' ? 'active' : 'suspended';
    setBusy('status');
    setFeedback(null);
    const res = await toggleUserStatusAction({
      userId: profile.id,
      status: nextStatus,
      reason: nextStatus === 'suspended' ? 'Suspended from Admin Detail Page' : 'Reactivated by Admin',
    });
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else {
      setProfile((p) => ({ ...p, status: nextStatus }));
      setFeedback({ type: 'success', text: `Account status changed to ${nextStatus}.` });
      router.refresh();
    }
    setBusy(null);
  }

  async function handleSendAlert(e: React.FormEvent) {
    e.preventDefault();
    if (!alertTitle.trim() || !alertMessage.trim()) return;
    setBusy('alert');
    setFeedback(null);
    const res = await adminSendDirectNotificationAction({
      userId: profile.id,
      recipientRole: profile.role === 'provider' ? 'provider' : 'customer',
      title: alertTitle.trim(),
      message: alertMessage.trim(),
    });
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else {
      setAlertTitle('');
      setAlertMessage('');
      setFeedback({ type: 'success', text: 'Direct notification sent via In-App Realtime + FCM Push.' });
      router.refresh();
    }
    setBusy(null);
  }

  async function handleIssueReply(
    ticketId: string,
    nextStatus: 'in_progress' | 'resolved' | 'closed'
  ) {
    const msg = replyTexts[ticketId] || '';
    setBusy(`ticket:${ticketId}`);
    setFeedback(null);
    const res = await adminRespondToIssueAction({
      ticketId,
      message: msg,
      nextStatus,
    });
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else if (res.ticket) {
      setTickets((prev) => prev.map((t) => (t.id === ticketId ? res.ticket! : t)));
      setReplyTexts((prev) => ({ ...prev, [ticketId]: '' }));
      setFeedback({ type: 'success', text: `Issue ${res.ticket.ticket_number} updated (${nextStatus}).` });
      router.refresh();
    }
    setBusy(null);
  }

  async function handleIssueRefundResolution(ticketId: string) {
    setBusy(`refund:${ticketId}`);
    setFeedback(null);
    const res = await resolveDisputeAction({
      ticketId,
      resolution: 'refund_full',
      resolutionNotes: replyTexts[ticketId]?.trim() || 'Admin approved 100% refund from User Detail Console',
    });
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else {
      setTickets((prev) => prev.map((t) => (t.id === ticketId ? { ...t, status: 'resolved' } : t)));
      setFeedback({ type: 'success', text: 'Full refund initiated and issue resolved.' });
      router.refresh();
    }
    setBusy(null);
  }

  return (
    <div className="space-y-6 max-w-7xl">
      {/* Breadcrumb & Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-5">
        <div className="space-y-1">
          <Link
            href="/admin/users"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-cyan-400 hover:underline"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Drivers &amp; Users Directory</span>
          </Link>
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <h1 className="text-2xl font-black text-white">{profile.full_name}</h1>
            <span className="font-mono text-xs font-bold px-2.5 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
              {profile.customer_public_id || profile.id.slice(0, 12)}
            </span>
            <span className="text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full bg-purple-500/15 text-purple-300 border border-purple-500/30">
              {profile.role}
            </span>
            <span
              className={`text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full border ${
                profile.status === 'suspended'
                  ? 'bg-rose-500/20 text-rose-300 border-rose-500/30'
                  : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
              }`}
            >
              {profile.status || 'active'}
            </span>
          </div>
          <p className="text-xs text-slate-400 font-mono">
            Full Email: <span className="text-white">{profile.email || 'None'}</span> • Full Mobile:{' '}
            <span className="text-white">{profile.phone || 'None'}</span> • Internal ID: {profile.id}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isAlsoProvider && (
            <Link
              href={`/admin/hosts/${profile.id}`}
              className="px-3.5 py-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/30 text-xs font-bold flex items-center gap-1.5"
            >
              <Building2 className="w-3.5 h-3.5" />
              <span>View Host / Owner File</span>
            </Link>
          )}
          <button
            type="button"
            disabled={busy === 'status'}
            onClick={handleToggleSuspend}
            className={`px-4 py-2 rounded-xl text-xs font-bold border transition-colors ${
              profile.status === 'suspended'
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-500'
                : 'bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border-rose-500/40'
            }`}
          >
            {profile.status === 'suspended' ? 'Reactivate Account' : 'Suspend Account'}
          </button>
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
          <span className="text-[11px] text-slate-400">Total Bookings</span>
          <p className="text-xl font-black text-white font-mono mt-1">{bookings.length}</p>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <span className="text-[11px] text-slate-400">Lifetime Spend</span>
          <p className="text-xl font-black text-cyan-300 font-mono mt-1">₹{lifetimeSpend.toFixed(2)}</p>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <span className="text-[11px] text-slate-400">Refunds Completed</span>
          <p className="text-xl font-black text-rose-300 font-mono mt-1">₹{totalRefunded.toFixed(2)}</p>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <span className="text-[11px] text-slate-400">Vehicles Registered</span>
          <p className="text-xl font-black text-white font-mono mt-1">{vehicles.length}</p>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <span className="text-[11px] text-slate-400">Issues / Tickets</span>
          <p className="text-xl font-black text-amber-300 font-mono mt-1">
            {tickets.filter((t) => t.status === 'open' || t.status === 'in_progress').length} Open ({tickets.length})
          </p>
        </div>
      </div>

      {/* Left Column: Full Editable Profile & Direct Alert | Right Column: Vehicles & Role */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <form onSubmit={handleSaveProfile} className="lg:col-span-2 bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <User className="w-4 h-4 text-cyan-400" />
              <span>Complete Unmasked Driver / Customer Profile Controls</span>
            </h2>
            <span className="text-[10px] text-slate-500 font-mono">
              Joined {new Date(profile.created_at).toLocaleDateString('en-IN')}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <div>
              <label className="block text-slate-400 font-semibold mb-1">Full Legal Name</label>
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              />
            </div>
            <div>
              <label className="block text-slate-400 font-semibold mb-1">Full Email Address</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-400 font-semibold mb-1">Full Mobile Number</label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-400 font-semibold mb-1">Risk Score (0-100)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={riskScore}
                  onChange={(e) => setRiskScore(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                />
              </div>
              <div className="flex items-end pb-2">
                <label className="flex items-center gap-2 cursor-pointer text-slate-300">
                  <input
                    type="checkbox"
                    checked={phoneVerified}
                    onChange={(e) => setPhoneVerified(e.target.checked)}
                    className="rounded accent-cyan-500"
                  />
                  <span>Phone Verified</span>
                </label>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800">
            <div className="flex items-center gap-2 text-xs">
              <UserCog className="w-4 h-4 text-purple-400" />
              <select
                value={selectedRole}
                onChange={(e) => setSelectedRole(e.target.value as UserRole)}
                className="px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-200"
              >
                <option value="customer">customer</option>
                <option value="provider">provider</option>
                <option value="support_agent">support_agent</option>
                <option value="operations_manager">operations_manager</option>
                <option value="finance_manager">finance_manager</option>
                <option value="verification_manager">verification_manager</option>
                <option value="admin">admin</option>
                <option value="super_admin">super_admin</option>
              </select>
              <button
                type="button"
                disabled={busy === 'role' || selectedRole === profile.role}
                onClick={handleRoleChange}
                className="px-3 py-1.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-bold disabled:opacity-40"
              >
                Apply Role
              </button>
            </div>

            <button
              type="submit"
              disabled={busy === 'profile'}
              className="px-4 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
            >
              {busy === 'profile' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              <span>Save Profile Changes</span>
            </button>
          </div>
        </form>

        {/* Vehicles + Direct Alert */}
        <div className="space-y-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
              <Car className="w-4 h-4 text-cyan-400" />
              <span>Registered Vehicles ({vehicles.length})</span>
            </h3>
            {vehicles.length === 0 ? (
              <p className="text-xs text-slate-500">No vehicles saved on profile.</p>
            ) : (
              <div className="space-y-2">
                {vehicles.map((v) => (
                  <div key={v.id} className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between text-xs">
                    <div>
                      <span className="font-mono font-bold text-white block">{v.registration_number}</span>
                      <span className="text-[10px] text-slate-400">{v.make_model || 'Standard vehicle'}</span>
                    </div>
                    <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                      {v.vehicle_type.replace(/_/g, ' ')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <form onSubmit={handleSendAlert} className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3 text-xs">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
              <Bell className="w-4 h-4 text-amber-400" />
              <span>Send Direct Alert ({devices.filter((d) => d.is_active).length} Push Devices)</span>
            </h3>
            <input
              type="text"
              value={alertTitle}
              onChange={(e) => setAlertTitle(e.target.value)}
              placeholder="Alert title..."
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
            />
            <textarea
              rows={2}
              value={alertMessage}
              onChange={(e) => setAlertMessage(e.target.value)}
              placeholder="Message sent via In-App Realtime + Firebase FCM..."
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
            />
            <button
              type="submit"
              disabled={busy === 'alert' || !alertTitle.trim() || !alertMessage.trim()}
              className="w-full py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-bold flex items-center justify-center gap-1.5 disabled:opacity-40"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Dispatch Direct Notice</span>
            </button>
          </form>
        </div>
      </div>

      {/* Tabs: Bookings | Issues | Cancellations/Refunds | Notifications & Audit */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap gap-2 bg-slate-950">
          {(
            [
              { id: 'bookings', label: `Bookings (${bookings.length})` },
              { id: 'issues', label: `Support & Issues (${tickets.length})` },
              { id: 'financials', label: `Cancellations & Refunds (${cancelRequests.length + refunds.length})` },
              { id: 'activity', label: `Alerts & Audit (${notifications.length + auditLogs.length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                activeTab === t.id ? 'bg-cyan-600 text-white' : 'text-slate-400 hover:text-white bg-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="p-5">
          {activeTab === 'bookings' && (
            <div className="space-y-2.5">
              {bookings.length === 0 ? (
                <p className="text-xs text-slate-500">No bookings recorded for this driver.</p>
              ) : (
                bookings.map((b) => (
                  <div key={b.id} className="p-4 rounded-xl bg-slate-950 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-cyan-400">{b.booking_reference}</span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-800 text-slate-200">
                          {b.status}
                        </span>
                        {b.checkout_status && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-purple-500/15 text-purple-300">
                            {b.checkout_status}
                          </span>
                        )}
                      </div>
                      <div className="text-slate-300">
                        Space:{' '}
                        <Link href={`/admin/listings/${b.space_id}`} className="text-cyan-300 font-semibold hover:underline">
                          {b.space?.title || b.space_id}
                        </Link>{' '}
                        • Vehicle: <span className="font-mono">{b.vehicle?.registration_number || 'N/A'}</span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {new Date(b.start_time).toLocaleString('en-IN')} → {new Date(b.end_time).toLocaleString('en-IN')}
                      </div>
                    </div>
                    <div className="text-right space-y-1 shrink-0">
                      <div className="font-mono font-bold text-white text-sm">₹{Number(b.total_amount).toFixed(2)}</div>
                      <div className="text-[10px] text-slate-400">
                        Admin Fee+Tax: ₹{(Number(b.platform_fee || 0) + Number(b.tax_amount || 0)).toFixed(2)}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {activeTab === 'issues' && (
            <div className="space-y-4">
              {tickets.length === 0 ? (
                <p className="text-xs text-slate-500">No support tickets or disputes submitted by this user.</p>
              ) : (
                tickets.map((t) => (
                  <div key={t.id} className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-purple-300">{t.ticket_number}</span>
                        <span className="font-bold text-white">{t.subject}</span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-500/20 text-amber-300">
                          {t.status}
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-500">{new Date(t.created_at).toLocaleString('en-IN')}</span>
                    </div>

                    {Array.isArray(t.messages) && t.messages.length > 0 && (
                      <div className="space-y-1.5 bg-slate-900 p-3 rounded-lg border border-slate-800">
                        {t.messages.map((m: any, idx: number) => (
                          <div key={idx} className="text-[11px]">
                            <span className="font-bold text-cyan-300">{m.sender_name || m.sender_role || 'User'}: </span>
                            <span className="text-slate-200">{m.body || m.message || JSON.stringify(m)}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={replyTexts[t.id] || ''}
                        onChange={(e) => setReplyTexts((p) => ({ ...p, [t.id]: e.target.value }))}
                        placeholder="Write admin response or resolution note..."
                        className="flex-1 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                      />
                      <button
                        type="button"
                        disabled={busy === `ticket:${t.id}`}
                        onClick={() => handleIssueReply(t.id, 'in_progress')}
                        className="px-3 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white font-bold"
                      >
                        Send Reply
                      </button>
                      <button
                        type="button"
                        disabled={busy === `ticket:${t.id}`}
                        onClick={() => handleIssueReply(t.id, 'resolved')}
                        className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold"
                      >
                        Mark Resolved
                      </button>
                      {t.booking_id && t.status !== 'resolved' && (
                        <button
                          type="button"
                          disabled={busy === `refund:${t.id}`}
                          onClick={() => handleIssueRefundResolution(t.id)}
                          className="px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center gap-1"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Full Refund</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {activeTab === 'financials' && (
            <div className="space-y-4 text-xs">
              <h4 className="font-bold text-slate-300 uppercase">Cancellation Requests ({cancelRequests.length}) &amp; Refunds ({refunds.length})</h4>
              {cancelRequests.length === 0 && refunds.length === 0 ? (
                <p className="text-slate-500">No cancellations or refunds recorded.</p>
              ) : (
                <div className="space-y-2">
                  {refunds.map((r) => (
                    <div key={r.id} className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between">
                      <div>
                        <span className="font-mono font-bold text-rose-300">{r.refund_type}</span>
                        <span className="text-slate-400 ml-2">{r.reason}</span>
                      </div>
                      <div className="font-mono font-bold text-white">
                        ₹{Number(r.approved_amount ?? r.requested_amount ?? 0).toFixed(2)} ({r.status})
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'activity' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="space-y-2">
                <h4 className="font-bold text-slate-300 uppercase">Recent Notifications ({notifications.length})</h4>
                {notifications.slice(0, 10).map((n) => (
                  <div key={n.id} className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                    <div className="font-bold text-white">{n.title}</div>
                    <p className="text-slate-400 mt-0.5">{n.message}</p>
                    <span className="text-[10px] font-mono text-slate-500">{n.notification_type} • {new Date(n.created_at).toLocaleString('en-IN')}</span>
                  </div>
                ))}
              </div>
              <div className="space-y-2">
                <h4 className="font-bold text-slate-300 uppercase">Security &amp; Operations Audit Trail ({auditLogs.length})</h4>
                {auditLogs.slice(0, 10).map((l) => (
                  <div key={l.id} className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                    <div className="font-mono font-bold text-cyan-300">{l.action}</div>
                    <p className="text-slate-300 mt-0.5">{l.details}</p>
                    <span className="text-[10px] text-slate-500">{l.operator_email} • {new Date(l.timestamp).toLocaleString('en-IN')}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
