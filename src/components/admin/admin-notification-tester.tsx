'use client';

import { useState, useEffect, useCallback } from 'react';
import {
  Send,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Loader2,
  RefreshCw,
  Bell,
  Smartphone,
  Info,
} from 'lucide-react';

interface TestEventOption {
  eventType: string;
  label: string;
  defaultRole: 'customer' | 'provider' | 'admin';
  sampleTitle: string;
  sampleMessage: string;
  link: string;
}

interface TestRecipientOption {
  id: string;
  fullName: string;
  email: string | null;
  role: string;
  activeDeviceCount: number;
}

interface FcmStatus {
  configured: boolean;
  projectId: string | null;
  missingEnvVars: string[];
}

interface DeliveryDetail {
  id: string;
  channel: string;
  status: string;
  providerMessageId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  attemptCount?: number;
  sentAt?: string | null;
  createdAt: string;
}

interface TestRunResponse {
  success: boolean;
  timestamp: string;
  eventId: string;
  eventType: string;
  channelMode: string;
  recipient: {
    id: string;
    fullName: string;
    role: string;
    activeDeviceCount: number;
  };
  fcm: FcmStatus;
  created: boolean;
  notificationId: string | null;
  inAppStatus: string;
  inAppError: string | null;
  pushAttempted: number;
  pushSucceeded: number;
  pushFailed: number;
  deliveries: DeliveryDetail[];
}

export function AdminNotificationTester() {
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [events, setEvents] = useState<TestEventOption[]>([]);
  const [recipients, setRecipients] = useState<TestRecipientOption[]>([]);
  const [fcm, setFcm] = useState<FcmStatus>({ configured: false, projectId: null, missingEnvVars: [] });
  const [recentDeliveries, setRecentDeliveries] = useState<DeliveryDetail[]>([]);

  const [selectedRecipientId, setSelectedRecipientId] = useState('');
  const [selectedEventType, setSelectedEventType] = useState('ADMIN_DIRECT_NOTICE');
  const [channelMode, setChannelMode] = useState<'in_app_and_push' | 'in_app_only' | 'push_only'>(
    'in_app_and_push'
  );
  const [customNote, setCustomNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<TestRunResponse | null>(null);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/notifications/test', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || 'Failed to load notification test configuration.');
        return;
      }
      setEvents(data.events || []);
      setRecipients(data.recipients || []);
      setFcm(data.fcm || { configured: false, projectId: null, missingEnvVars: [] });
      setRecentDeliveries(data.recentTestDeliveries || []);
      if (data.recipients?.length > 0 && !selectedRecipientId) {
        setSelectedRecipientId(data.recipients[0].id);
      }
    } catch {
      setError('Network error loading notification test utility.');
    } finally {
      setLoading(false);
    }
  }, [selectedRecipientId]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleRunTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRecipientId) {
      setError('Please select a test recipient.');
      return;
    }

    setSending(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/notifications/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipientUserId: selectedRecipientId,
          eventType: selectedEventType,
          channelMode,
          customNote: customNote.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || 'Failed to dispatch test notification.');
        return;
      }
      setLastResult(data as TestRunResponse);
      setRecentDeliveries((prev) => [...(data.deliveries || []), ...prev].slice(0, 20));
    } catch {
      setError('Network error dispatching test notification.');
    } finally {
      setSending(false);
    }
  };

  const selectedRecipient = recipients.find((r) => r.id === selectedRecipientId);

  const renderStatusBadge = (status: string) => {
    if (status === 'sent') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
          <CheckCircle2 className="w-3.5 h-3.5" /> Sent
        </span>
      );
    }
    if (status === 'failed') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-red-100 text-red-800">
          <XCircle className="w-3.5 h-3.5" /> Failed
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-700">
        <Info className="w-3.5 h-3.5" /> {status}
      </span>
    );
  };

  return (
    <section className="bg-surface text-foreground rounded-card p-5 sm:p-6 border border-border space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-primary mb-1">
            <ShieldCheck className="w-4 h-4" />
            Admin-Only Diagnostic Utility
          </div>
          <h2 className="text-lg font-bold tracking-tight">Notification Delivery Tester</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Triggers clearly marked <span className="font-semibold">[TEST]</span> notifications using real Supabase
            and Firebase FCM v1 delivery without creating fake bookings or payments.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadConfig()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control border border-border text-xs font-semibold hover:bg-surface-muted transition-colors disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* FCM Server Credential Status */}
      {!loading && (
        <div
          className={`rounded-control border p-3 text-xs flex items-start gap-2.5 ${
            fcm.configured
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          {fcm.configured ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
          )}
          <div>
            <p className="font-semibold">
              {fcm.configured
                ? `Firebase FCM HTTP v1 Ready (Project: ${fcm.projectId || 'configured'})`
                : 'Firebase Server Service Account Missing — Push Delivery Will Fail Honestly'}
            </p>
            {!fcm.configured && (
              <p className="mt-1 opacity-90">
                Missing server environment variable(s):{' '}
                <code className="font-mono font-semibold">
                  {fcm.missingEnvVars.join(', ') || 'FIREBASE_SERVICE_ACCOUNT_JSON'}
                </code>
                . In-app notifications will still persist and deliver over Realtime/SSE.
              </p>
            )}
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-control border border-red-200 bg-red-50 p-3 text-xs text-red-800 flex items-center gap-2">
          <XCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleRunTest} className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-foreground">Test Recipient</label>
          <select
            value={selectedRecipientId}
            onChange={(e) => setSelectedRecipientId(e.target.value)}
            disabled={loading || recipients.length === 0}
            className="w-full rounded-control border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
          >
            {recipients.length === 0 && <option value="">No users found</option>}
            {recipients.map((r) => (
              <option key={r.id} value={r.id}>
                {r.fullName} ({r.role}) — {r.activeDeviceCount} active push device(s)
              </option>
            ))}
          </select>
          {selectedRecipient && (
            <p className="text-[11px] text-muted-foreground flex items-center gap-1">
              <Smartphone className="w-3 h-3" />
              {selectedRecipient.activeDeviceCount > 0
                ? `${selectedRecipient.activeDeviceCount} active registered browser/device token(s).`
                : 'No active push token registered for this user (push will be skipped).'}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-foreground">Notification Event</label>
          <select
            value={selectedEventType}
            onChange={(e) => setSelectedEventType(e.target.value)}
            disabled={loading || events.length === 0}
            className="w-full rounded-control border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
          >
            {events.map((ev) => (
              <option key={ev.eventType} value={ev.eventType}>
                {ev.label} ({ev.eventType})
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-foreground">Delivery Channel Mode</label>
          <select
            value={channelMode}
            onChange={(e) =>
              setChannelMode(e.target.value as 'in_app_and_push' | 'in_app_only' | 'push_only')
            }
            className="w-full rounded-control border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
          >
            <option value="in_app_and_push">In-App + Browser Push</option>
            <option value="in_app_only">In-App Only</option>
            <option value="push_only">Browser Push Only</option>
          </select>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-foreground">Optional Test Note</label>
          <input
            type="text"
            value={customNote}
            onChange={(e) => setCustomNote(e.target.value)}
            maxLength={180}
            placeholder="e.g. Staging smoke test before deploy"
            className="w-full rounded-control border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
          />
        </div>

        <div className="md:col-span-2 flex items-center justify-between gap-3 pt-1">
          <p className="text-[11px] text-muted-foreground flex items-center gap-1">
            <Bell className="w-3.5 h-3.5" />
            All test records are stamped with <code className="font-mono">metadata.is_test = true</code>.
          </p>
          <button
            type="submit"
            disabled={sending || loading || !selectedRecipientId}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-control bg-primary text-white text-sm font-semibold hover:bg-primary-hover transition-colors disabled:opacity-60"
          >
            {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            {sending ? 'Dispatching...' : 'Send Test Notification'}
          </button>
        </div>
      </form>

      {/* Latest Test Run Actual Result */}
      {lastResult && (
        <div className="rounded-control border border-border bg-surface-muted/40 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold">Actual Delivery Result</h3>
            <span className="text-[11px] font-mono text-muted-foreground">
              {new Date(lastResult.timestamp).toLocaleString()}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
            <div className="bg-surface rounded-control border border-border p-2.5">
              <div className="text-muted-foreground mb-1">In-App Delivery</div>
              {renderStatusBadge(lastResult.inAppStatus)}
              {lastResult.inAppError && (
                <p className="text-[11px] text-red-700 mt-1">{lastResult.inAppError}</p>
              )}
            </div>
            <div className="bg-surface rounded-control border border-border p-2.5">
              <div className="text-muted-foreground mb-1">Push Attempts</div>
              <div className="font-semibold">
                {lastResult.pushAttempted} attempted · {lastResult.pushSucceeded} sent ·{' '}
                {lastResult.pushFailed} failed
              </div>
            </div>
            <div className="bg-surface rounded-control border border-border p-2.5">
              <div className="text-muted-foreground mb-1">Event / Notification ID</div>
              <div className="font-mono text-[11px] break-all">{lastResult.eventId}</div>
              {lastResult.notificationId && (
                <div className="font-mono text-[10px] text-muted-foreground mt-0.5 break-all">
                  notif: {lastResult.notificationId}
                </div>
              )}
            </div>
          </div>

          {lastResult.deliveries.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th className="py-1.5 pr-3 font-semibold">Channel</th>
                    <th className="py-1.5 pr-3 font-semibold">Status</th>
                    <th className="py-1.5 pr-3 font-semibold">Provider Message / Error</th>
                    <th className="py-1.5 font-semibold">Timestamp</th>
                  </tr>
                </thead>
                <tbody>
                  {lastResult.deliveries.map((d) => (
                    <tr key={d.id} className="border-b border-border/60 last:border-0">
                      <td className="py-1.5 pr-3 font-mono">{d.channel}</td>
                      <td className="py-1.5 pr-3">{renderStatusBadge(d.status)}</td>
                      <td className="py-1.5 pr-3 font-mono text-[11px] break-all">
                        {d.providerMessageId ||
                          (d.errorCode || d.errorMessage
                            ? `${d.errorCode || 'ERROR'}: ${d.errorMessage || ''}`
                            : '—')}
                      </td>
                      <td className="py-1.5 text-[11px] text-muted-foreground whitespace-nowrap">
                        {new Date(d.createdAt).toLocaleTimeString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Recent Test History */}
      {recentDeliveries.length > 0 && !lastResult && (
        <div className="space-y-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Recent Test Delivery Logs
          </h3>
          <div className="overflow-x-auto rounded-control border border-border">
            <table className="w-full text-left text-xs">
              <thead className="bg-surface-muted/60 text-muted-foreground">
                <tr>
                  <th className="py-2 px-3 font-semibold">Channel</th>
                  <th className="py-2 px-3 font-semibold">Status</th>
                  <th className="py-2 px-3 font-semibold">Details</th>
                  <th className="py-2 px-3 font-semibold">Time</th>
                </tr>
              </thead>
              <tbody>
                {recentDeliveries.slice(0, 8).map((d) => (
                  <tr key={d.id} className="border-t border-border/60">
                    <td className="py-2 px-3 font-mono">{d.channel}</td>
                    <td className="py-2 px-3">{renderStatusBadge(d.status)}</td>
                    <td className="py-2 px-3 font-mono text-[11px] break-all">
                      {d.providerMessageId || d.errorMessage || d.errorCode || '—'}
                    </td>
                    <td className="py-2 px-3 text-[11px] text-muted-foreground whitespace-nowrap">
                      {new Date(d.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
