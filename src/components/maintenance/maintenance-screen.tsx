'use client';

import { useState, useEffect } from 'react';
import { Wrench, RefreshCw, Phone, Mail, ShieldCheck, Clock } from 'lucide-react';
import { subscribePortalRealtimeEvents } from '@/lib/realtime/use-portal-sync';

export function MaintenanceScreen({
  supportHotline = '+91 79 4900 1234',
  supportEmail = 'ops@parkbnb.in',
  portalType = 'public',
  onRestored,
}: {
  supportHotline?: string;
  supportEmail?: string;
  portalType?: 'customer' | 'host' | 'public';
  onRestored?: () => void;
}) {
  const [checking, setChecking] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const checkIfRestored = async () => {
    setChecking(true);
    setStatusNotice(null);
    try {
      const res = await fetch('/api/maintenance/status', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data.maintenanceMode === false) {
          if (onRestored) {
            onRestored();
          } else {
            window.location.href = portalType === 'host' ? '/host' : portalType === 'customer' ? '/account' : '/';
          }
          return;
        }
        setStatusNotice('Maintenance is still in progress. Please check back shortly.');
      }
    } catch {
      setStatusNotice('Unable to reach server. Please retry in a moment.');
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    const unsub = subscribePortalRealtimeEvents((evt) => {
      if (evt.domain === 'system' && evt.patch?.emergencyMaintenanceMode === false) {
        if (onRestored) {
          onRestored();
        } else {
          window.location.reload();
        }
      }
    }, ['system']);

    const poll = setInterval(async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await fetch('/api/maintenance/status', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (data.maintenanceMode === false) {
            if (onRestored) {
              onRestored();
            } else {
              window.location.reload();
            }
          }
        }
      } catch {
        // Ignore network errors while polling
      }
    }, 5000);

    return () => {
      unsub();
      clearInterval(poll);
    };
  }, [onRestored]);

  const portalLabel =
    portalType === 'host'
      ? 'Owner / Host Portal'
      : portalType === 'customer'
        ? 'Customer / Driver Portal'
        : 'ParkBnB Platform';

  return (
    <div className="fixed inset-0 z-[200] overflow-y-auto min-h-[100dvh] w-full bg-slate-950 text-slate-100 flex items-center justify-center p-4 sm:p-6">
      <div className="max-w-lg w-full bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-10 shadow-2xl text-center space-y-6">
        <div className="mx-auto w-16 h-16 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center">
          <Wrench className="w-8 h-8" />
        </div>

        <div className="space-y-2">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[11px] font-mono font-bold uppercase tracking-wider">
            <Clock className="w-3.5 h-3.5" />
            <span>{portalLabel} • Maintenance Mode</span>
          </span>
          <h1 className="text-2xl sm:text-3xl font-black text-white tracking-tight">
            We&apos;ll Be Back Shortly
          </h1>
          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
            ParkBnB is currently undergoing scheduled maintenance. All customer and parking owner services are temporarily paused to keep your bookings, listings, and payments safe.
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 text-left space-y-2 text-xs text-slate-300">
          <div className="flex items-center gap-2 font-semibold text-emerald-300">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>Your existing bookings, vehicles, and earnings data are completely safe.</span>
          </div>
          <p className="text-[11px] text-slate-400">
            This screen will automatically unlock as soon as platform operations resume.
          </p>
        </div>

        {statusNotice && (
          <p className="text-xs font-semibold text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl px-3 py-2">
            {statusNotice}
          </p>
        )}

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
          <button
            type="button"
            onClick={checkIfRestored}
            disabled={checking}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-lg shadow-emerald-600/20 transition-colors disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${checking ? 'animate-spin' : ''}`} />
            <span>{checking ? 'Checking Status...' : 'Check Service Status'}</span>
          </button>
        </div>

        <div className="pt-4 border-t border-slate-800 flex flex-col sm:flex-row items-center justify-center gap-4 text-[11px] text-slate-400 font-mono">
          {supportHotline && (
            <span className="inline-flex items-center gap-1.5">
              <Phone className="w-3.5 h-3.5 text-cyan-400" />
              <span>{supportHotline}</span>
            </span>
          )}
          {supportEmail && (
            <span className="inline-flex items-center gap-1.5">
              <Mail className="w-3.5 h-3.5 text-cyan-400" />
              <span>{supportEmail}</span>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
