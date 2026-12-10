'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  Zap,
  ShieldCheck,
  Sliders,
  Building2,
  Timer,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import {
  adminGetQuickBookWorkspaceAction,
  adminUpdateGlobalQuickBookConfigAction,
  adminUpdateListingQuickBookAction,
} from '@/server/actions/quick-book-actions';
import { GlobalQuickBookConfig } from '@/lib/quick-book/quick-book-service';

export interface AdminQuickBookWorkspaceView {
  globalConfig: GlobalQuickBookConfig;
  listings: Array<{
    id: string;
    title: string;
    city: string;
    area: string;
    hourlyRate: number;
    totalCapacity: number;
    quickBookEnabled: boolean;
    settings: any;
  }>;
  activeHolds: any[];
  expiredHolds: any[];
  quickBookings: any[];
  failedQuickBookings: any[];
  auditLogs: any[];
}

export function QuickBookAdminClient({
  initialWorkspace,
}: {
  initialWorkspace: AdminQuickBookWorkspaceView;
}) {
  const [workspace, setWorkspace] = useState<AdminQuickBookWorkspaceView>(initialWorkspace);
  const [tab, setTab] = useState<'global' | 'listings' | 'holds' | 'failures'>('global');

  const [enabled, setEnabled] = useState<boolean>(workspace.globalConfig.quickBookEnabled);
  const [holdMinutes, setHoldMinutes] = useState<number>(workspace.globalConfig.defaultHoldMinutes || 5);
  const [minMinutes, setMinMinutes] = useState<number>(workspace.globalConfig.minDurationMinutes || 30);
  const [maxMinutes, setMaxMinutes] = useState<number>(workspace.globalConfig.maxDurationMinutes || 480);
  const [durationsText, setDurationsText] = useState<string>(
    (workspace.globalConfig.allowedDurations || [30, 60, 120, 180, 240]).join(', ')
  );
  const [radiiText, setRadiiText] = useState<string>(
    (workspace.globalConfig.radiusStepsKm || [1, 2, 3, 5]).join(', ')
  );

  const [savingGlobal, setSavingGlobal] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  async function refreshWorkspace() {
    setRefreshing(true);
    const res = await adminGetQuickBookWorkspaceAction();
    setRefreshing(false);
    if ((res as any).success) {
      const data = res as any;
      const nowMs = Date.now();
      setWorkspace({
        globalConfig: data.globalConfig,
        listings: (data.spacesWithSettings || []).map((entry: any) => ({
          id: entry.space.id,
          title: entry.space.title,
          city: entry.space.property?.city || 'India',
          area: entry.space.property?.area || '',
          hourlyRate: entry.space.hourly_rate,
          totalCapacity: entry.space.total_capacity || 1,
          quickBookEnabled: Boolean(entry.settings?.is_enabled && !entry.settings?.admin_disabled),
          settings: entry.settings,
        })),
        activeHolds: (data.holds || []).filter(
          (h: any) => h.is_active && new Date(h.expires_at).getTime() > nowMs
        ),
        expiredHolds: (data.holds || []).filter(
          (h: any) => !h.is_active || new Date(h.expires_at).getTime() <= nowMs
        ),
        quickBookings: data.quickBookBookings || [],
        failedQuickBookings: (data.quickBookBookings || []).filter((b: any) =>
          ['payment_failed', 'expired', 'cancelled_by_admin'].includes(b.status)
        ),
        auditLogs: data.auditLogs || [],
      });
    }
  }

  async function handleSaveGlobal(e: React.FormEvent) {
    e.preventDefault();
    setSavingGlobal(true);
    setToast(null);

    const parsedDurations = durationsText
      .split(',')
      .map((s: string) => Number(s.trim()))
      .filter((n: number) => !isNaN(n) && n >= 15);
    const parsedRadii = radiiText
      .split(',')
      .map((s: string) => Number(s.trim()))
      .filter((n: number) => !isNaN(n) && n >= 1);

    const res = await adminUpdateGlobalQuickBookConfigAction({
      quickBookEnabled: enabled,
      defaultHoldMinutes: holdMinutes,
      minDurationMinutes: minMinutes,
      maxDurationMinutes: maxMinutes,
      allowedDurations: parsedDurations.length ? parsedDurations : [30, 60, 120, 180, 240],
      radiusStepsKm: parsedRadii.length ? parsedRadii : [1, 2, 3, 5],
    });

    setSavingGlobal(false);
    if ((res as any).error) {
      setToast({ type: 'error', text: (res as any).error });
      return;
    }

    setToast({ type: 'success', text: 'Global Quick Book settings updated across platform.' });
    await refreshWorkspace();
  }

  async function handleToggleListing(listingId: string, nextState: boolean) {
    setTogglingId(listingId);
    setToast(null);
    const res = await adminUpdateListingQuickBookAction({
      listingId,
      updates: {
        is_enabled: nextState,
        admin_disabled: !nextState,
      },
    });
    setTogglingId(null);

    if ((res as any).error) {
      setToast({ type: 'error', text: (res as any).error });
      return;
    }

    setToast({
      type: 'success',
      text: nextState ? 'Quick Book enabled for listing.' : 'Quick Book paused for listing.',
    });
    await refreshWorkspace();
  }

  return (
    <div className="space-y-6 max-w-7xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-5">
        <div>
          <span className="text-[11px] font-mono uppercase tracking-wider text-amber-400 font-bold flex items-center gap-1.5">
            <Zap className="w-3.5 h-3.5 text-amber-400" />
            Quick Book Command Control
          </span>
          <h1 className="text-2xl font-black text-white mt-1">
            Quick Book (Park Now) Operations
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Manage platform-wide Quick Book availability, listing eligibility, active 5-minute holds, and conversion failure audits.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void refreshWorkspace()}
          disabled={refreshing}
          className="px-3.5 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs font-bold text-slate-200 hover:bg-slate-800 hover:text-white transition-colors flex items-center gap-1.5 w-fit disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 text-cyan-400 ${refreshing ? 'animate-spin' : ''}`} />
          <span>Refresh Telemetry</span>
        </button>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1">
          <span className="text-[11px] font-semibold text-slate-400 block">Global Status</span>
          <span className={`text-lg font-extrabold ${workspace.globalConfig.quickBookEnabled ? 'text-emerald-400' : 'text-amber-400'}`}>
            {workspace.globalConfig.quickBookEnabled ? 'Live Active' : 'Paused'}
          </span>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1">
          <span className="text-[11px] font-semibold text-slate-400 block">Quick Book Listings</span>
          <span className="text-lg font-extrabold text-white">
            {workspace.listings.filter((l) => l.quickBookEnabled).length} / {workspace.listings.length}
          </span>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1">
          <span className="text-[11px] font-semibold text-slate-400 block">Active 5-Min Holds</span>
          <span className="text-lg font-extrabold text-cyan-400">{workspace.activeHolds.length}</span>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1">
          <span className="text-[11px] font-semibold text-slate-400 block">Quick Bookings / Failures</span>
          <span className="text-lg font-extrabold text-white">
            {workspace.quickBookings.length} / <span className="text-rose-400">{workspace.failedQuickBookings.length}</span>
          </span>
        </div>
      </div>

      {toast && (
        <div
          className={`p-3.5 rounded-xl text-xs border flex items-center gap-2 ${
            toast.type === 'success'
              ? 'bg-emerald-950/60 border-emerald-700/60 text-emerald-200 font-semibold'
              : 'bg-rose-950/60 border-rose-700/60 text-rose-200 font-semibold'
          }`}
        >
          {toast.type === 'success' ? <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" /> : <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-3">
        {[
          { key: 'global', label: 'Global Rules & Limits', icon: Sliders },
          { key: 'listings', label: `Listings (${workspace.listings.length})`, icon: Building2 },
          { key: 'holds', label: `Active & Expired Holds (${workspace.activeHolds.length})`, icon: Timer },
          { key: 'failures', label: `Bookings & Failure Logs (${workspace.failedQuickBookings.length})`, icon: ShieldCheck },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key as any)}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors ${
                active
                  ? 'bg-cyan-600 text-white shadow-sm shadow-cyan-600/20'
                  : 'bg-slate-900 border border-slate-800 text-slate-300 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab 1: Global Settings */}
      {tab === 'global' && (
        <form onSubmit={handleSaveGlobal} className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-4">
            <div>
              <h2 className="text-base font-bold text-white">Marketplace Quick Book Governance</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Platform-wide guardrails for instant holds, search radii, and duration limits.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-slate-700 bg-slate-950 cursor-pointer w-fit">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="w-4 h-4 accent-cyan-500"
              />
              <span className="text-xs font-bold text-slate-100">
                {enabled ? 'Enabled Marketplace-Wide' : 'Globally Paused'}
              </span>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-200 mb-1.5">Default Hold Expiry (Minutes)</label>
              <input
                type="number"
                min={3}
                max={15}
                value={holdMinutes}
                onChange={(e) => setHoldMinutes(Number(e.target.value))}
                className="w-full px-3 py-2 text-xs text-slate-100 rounded-xl border border-slate-700 bg-slate-950 focus:border-cyan-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-200 mb-1.5">Min Permitted Duration (Mins)</label>
              <input
                type="number"
                min={15}
                max={240}
                step={15}
                value={minMinutes}
                onChange={(e) => setMinMinutes(Number(e.target.value))}
                className="w-full px-3 py-2 text-xs text-slate-100 rounded-xl border border-slate-700 bg-slate-950 focus:border-cyan-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-200 mb-1.5">Max Permitted Duration (Mins)</label>
              <input
                type="number"
                min={60}
                max={1440}
                step={30}
                value={maxMinutes}
                onChange={(e) => setMaxMinutes(Number(e.target.value))}
                className="w-full px-3 py-2 text-xs text-slate-100 rounded-xl border border-slate-700 bg-slate-950 focus:border-cyan-500 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-bold text-slate-200 mb-1.5">
                Permitted Customer Duration Pills (Comma-separated minutes)
              </label>
              <input
                type="text"
                value={durationsText}
                onChange={(e) => setDurationsText(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono text-slate-100 rounded-xl border border-slate-700 bg-slate-950 focus:border-cyan-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-200 mb-1.5">
                Progressive Radius Steps (km)
              </label>
              <input
                type="text"
                value={radiiText}
                onChange={(e) => setRadiiText(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono text-slate-100 rounded-xl border border-slate-700 bg-slate-950 focus:border-cyan-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex justify-end pt-3 border-t border-slate-800">
            <button
              type="submit"
              disabled={savingGlobal}
              className="px-5 py-2.5 bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-cyan-600/20 flex items-center gap-1.5 disabled:opacity-50"
            >
              {savingGlobal && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>Save Global Quick Book Policy</span>
            </button>
          </div>
        </form>
      )}

      {/* Tab 2: Listings Controls */}
      {tab === 'listings' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-950/80 border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="p-4">Listing</th>
                  <th className="p-4">City / Area</th>
                  <th className="p-4">Rate</th>
                  <th className="p-4">Capacity</th>
                  <th className="p-4">Quick Book Status</th>
                  <th className="p-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {workspace.listings.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-slate-400">
                      No approved listings found.
                    </td>
                  </tr>
                ) : (
                  workspace.listings.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-800/40 transition-colors">
                      <td className="p-4 font-bold text-white">{item.title}</td>
                      <td className="p-4 text-slate-300">
                        {item.area ? `${item.area}, ` : ''}{item.city}
                      </td>
                      <td className="p-4 font-mono text-slate-200">₹{item.hourlyRate}/hr</td>
                      <td className="p-4 font-mono text-slate-200">{item.totalCapacity} bay(s)</td>
                      <td className="p-4">
                        <span
                          className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase border ${
                            item.quickBookEnabled
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : 'bg-slate-800 text-slate-300 border-slate-700'
                          }`}
                        >
                          {item.quickBookEnabled ? 'Enabled' : 'Disabled'}
                        </span>
                      </td>
                      <td className="p-4 text-right space-x-2 whitespace-nowrap">
                        <button
                          type="button"
                          disabled={togglingId === item.id}
                          onClick={() => void handleToggleListing(item.id, !item.quickBookEnabled)}
                          className={`px-3 py-1.5 rounded-lg border text-[11px] font-bold transition-colors disabled:opacity-50 ${
                            item.quickBookEnabled
                              ? 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border-amber-500/30'
                              : 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 border-emerald-500/30'
                          }`}
                        >
                          {togglingId === item.id
                            ? 'Saving...'
                            : item.quickBookEnabled
                              ? 'Disable'
                              : 'Enable'}
                        </button>
                        <Link
                          href={`/parking/${item.id}`}
                          target="_blank"
                          className="inline-flex items-center px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-cyan-300 font-semibold border border-slate-700 transition-colors"
                        >
                          View
                        </Link>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 3: Holds Monitor */}
      {tab === 'holds' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-white">Active Holds ({workspace.activeHolds.length})</h3>
            {workspace.activeHolds.length === 0 ? (
              <p className="text-xs text-slate-400">No active Quick Book holds right now.</p>
            ) : (
              <div className="space-y-2 text-xs">
                {workspace.activeHolds.map((h) => (
                  <div key={h.id} className="p-3 rounded-xl bg-emerald-950/50 border border-emerald-700/50 flex justify-between text-emerald-200">
                    <div>
                      <span className="font-mono font-bold block text-white">{h.id.slice(0, 8)}</span>
                      <span className="text-emerald-300">Space {h.space_id.slice(0, 8)}</span>
                    </div>
                    <div className="text-right font-mono text-emerald-200">
                      <span>Expires {new Date(h.expires_at).toLocaleTimeString()}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-white">Recent Expired / Released Holds ({workspace.expiredHolds.length})</h3>
            {workspace.expiredHolds.length === 0 ? (
              <p className="text-xs text-slate-400">No expired Quick Book holds recorded.</p>
            ) : (
              <div className="space-y-2 text-xs">
                {workspace.expiredHolds.slice(0, 10).map((h) => (
                  <div key={h.id} className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex justify-between text-slate-200">
                    <span className="font-mono">{h.id.slice(0, 8)} • {h.status || 'expired'}</span>
                    <span className="text-slate-400">{new Date(h.expires_at).toLocaleTimeString()}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 4: Failures & Audit Logs */}
      {tab === 'failures' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
          <h3 className="text-sm font-bold text-white">Failed Conversions &amp; Late Payments ({workspace.failedQuickBookings.length})</h3>
          {workspace.failedQuickBookings.length === 0 ? (
            <p className="text-xs text-slate-400">No Quick Book payment failures or expired conversion incidents logged.</p>
          ) : (
            <div className="space-y-2 text-xs">
              {workspace.failedQuickBookings.map((b) => (
                <div key={b.id} className="p-3 rounded-xl bg-rose-950/50 border border-rose-700/50 flex items-center justify-between">
                  <div>
                    <span className="font-mono font-bold text-rose-200">{b.booking_reference}</span>
                    <p className="text-rose-300 mt-0.5">{b.cancellation_reason || b.status}</p>
                  </div>
                  <span className="font-bold text-white">₹{Number(b.total_amount).toFixed(2)}</span>
                </div>
              ))}
            </div>
          )}

          <h3 className="text-sm font-bold text-white pt-2 border-t border-slate-800">Recent Quick Book Audit Trail</h3>
          <div className="space-y-2 text-xs">
            {workspace.auditLogs.length === 0 ? (
              <p className="text-xs text-slate-400">No audit trail events logged yet.</p>
            ) : (
              workspace.auditLogs.slice(0, 12).map((log) => (
                <div key={log.id} className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-mono font-bold text-cyan-300">{log.action}</span>
                    <span className="text-slate-300 ml-2">{log.details}</span>
                  </div>
                  <span className="text-[10px] text-slate-400 shrink-0">
                    {new Date(log.created_at).toLocaleString()}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
