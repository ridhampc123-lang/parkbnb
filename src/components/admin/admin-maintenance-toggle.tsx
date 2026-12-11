'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { ShieldAlert, Power, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import {
  dispatchPortalRealtimeEvent,
  subscribePortalRealtimeEvents,
} from '@/lib/realtime/use-portal-sync';

export function AdminMaintenanceToggle({
  initialEnabled,
  canToggle,
}: {
  initialEnabled: boolean;
  canToggle: boolean;
}) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initialEnabled);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setEnabled(initialEnabled);
  }, [initialEnabled]);

  useEffect(() => {
    return subscribePortalRealtimeEvents((evt) => {
      if (evt.domain === 'system' && typeof evt.patch?.emergencyMaintenanceMode === 'boolean') {
        setEnabled(evt.patch.emergencyMaintenanceMode);
      }
    }, ['system']);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  async function handleToggle() {
    if (!canToggle || busy) return;
    const next = !enabled;
    setBusy(true);
    setNotice(null);

    try {
      const res = await fetch('/api/admin/maintenance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        cache: 'no-store',
        body: JSON.stringify({ enabled: next }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        setNotice({
          type: 'err',
          text: data.error || `Request failed (${res.status})`,
        });
        return;
      }

      if (typeof data.enabled === 'boolean') {
        setEnabled(data.enabled);
        dispatchPortalRealtimeEvent({
          domain: 'system',
          action: data.enabled ? 'MAINTENANCE_ENABLED' : 'MAINTENANCE_DISABLED',
          isPublic: true,
          patch: { emergencyMaintenanceMode: data.enabled },
        });
        setNotice({
          type: 'ok',
          text: data.enabled
            ? 'Maintenance ON — Customer & Owner panels locked'
            : 'Maintenance OFF — Panels restored',
        });
        router.refresh();
      }
    } catch (err: any) {
      setNotice({
        type: 'err',
        text: err?.message || 'Network error while toggling maintenance mode.',
      });
    } finally {
      setBusy(false);
    }
  }

  if (!canToggle) {
    if (!enabled) return null;
    return (
      <span className="px-2.5 py-1 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/30 text-[10px] font-bold font-mono flex items-center gap-1">
        <ShieldAlert className="w-3 h-3" />
        <span>MAINTENANCE ACTIVE</span>
      </span>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={handleToggle}
        disabled={busy}
        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-bold font-mono border transition-all cursor-pointer disabled:opacity-60 ${
          enabled
            ? 'bg-rose-600 hover:bg-rose-500 text-white border-rose-400 shadow-sm shadow-rose-600/30 animate-pulse'
            : 'bg-slate-800/90 hover:bg-slate-700 text-slate-200 border-slate-700'
        }`}
        title={enabled ? 'Click to end Maintenance Mode' : 'Click to start Root Maintenance Mode'}
      >
        {busy ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
        ) : (
          <Power className="w-3.5 h-3.5" />
        )}
        <span>
          {busy
            ? enabled
              ? 'Stopping...'
              : 'Starting...'
            : enabled
              ? 'MAINTENANCE ON • CLICK TO STOP'
              : 'Start Maintenance'}
        </span>
      </button>

      {notice && (
        <span
          className={`hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-semibold border ${
            notice.type === 'ok'
              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
              : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
          }`}
        >
          {notice.type === 'ok' ? (
            <CheckCircle2 className="w-3 h-3 shrink-0" />
          ) : (
            <AlertCircle className="w-3 h-3 shrink-0" />
          )}
          <span>{notice.text}</span>
        </span>
      )}
    </div>
  );
}
