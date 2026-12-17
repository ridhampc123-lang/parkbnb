'use client';

import { useState } from 'react';
import {
  Zap,
  Save,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Layers,
  IndianRupee,
} from 'lucide-react';
import { QuickBookingSettings } from '@/types/database';
import { saveOwnerQuickBookSettingsAction } from '@/server/actions/quick-book-actions';

interface QuickBookSettingsPanelProps {
  listingId: string;
  baseHourlyRate: number;
  initialTotalCapacity: number;
  initialSettings: QuickBookingSettings;
}

const WEEKDAYS = [
  { key: 1, label: 'Mon' },
  { key: 2, label: 'Tue' },
  { key: 3, label: 'Wed' },
  { key: 4, label: 'Thu' },
  { key: 5, label: 'Fri' },
  { key: 6, label: 'Sat' },
  { key: 0, label: 'Sun' },
];

export function QuickBookSettingsPanel({
  listingId,
  baseHourlyRate,
  initialTotalCapacity,
  initialSettings,
}: QuickBookSettingsPanelProps) {
  const [enabled, setEnabled] = useState<boolean>(initialSettings.is_enabled);
  const [totalCapacity, setTotalCapacity] = useState<number>(initialTotalCapacity || 1);
  const [hourlyRate, setHourlyRate] = useState<string>(String(baseHourlyRate || ''));
  const [minDurationMinutes, setMinDurationMinutes] = useState<number>(
    initialSettings.minimum_duration_minutes || 30
  );
  const [maxDurationMinutes, setMaxDurationMinutes] = useState<number>(
    initialSettings.maximum_duration_minutes || 480
  );
  const [incrementMinutes, setIncrementMinutes] = useState<number>(
    initialSettings.duration_increment_minutes || 30
  );
  const [minAdvanceNoticeMinutes, setMinAdvanceNoticeMinutes] = useState<number>(
    initialSettings.minimum_notice_minutes ?? 0
  );
  const [bufferMinutes, setBufferMinutes] = useState<number>(
    initialSettings.buffer_minutes ?? 10
  );
  const [maxAdvanceDays, setMaxAdvanceDays] = useState<number>(
    initialSettings.max_advance_days || 7
  );
  const [operatingStart, setOperatingStart] = useState<string>(
    (initialSettings.operating_hours_start || '00:00').slice(0, 5)
  );
  const [operatingEnd, setOperatingEnd] = useState<string>(
    (initialSettings.operating_hours_end || '23:59').slice(0, 5)
  );
  const [availableDays, setAvailableDays] = useState<number[]>(
    initialSettings.available_days?.length ? initialSettings.available_days : [0, 1, 2, 3, 4, 5, 6]
  );

  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [conflicts, setConflicts] = useState<any[]>([]);

  function toggleDay(dayKey: number) {
    setAvailableDays((prev) =>
      prev.includes(dayKey) ? prev.filter((d) => d !== dayKey) : [...prev, dayKey]
    );
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    setConflicts([]);

    const rateVal = hourlyRate.trim() ? Number(hourlyRate) : undefined;

    const res = await saveOwnerQuickBookSettingsAction({
      listingId,
      updates: {
        is_enabled: enabled,
        total_capacity: Math.max(1, Math.min(500, Math.round(totalCapacity || 1))),
        hourly_rate: rateVal && !isNaN(rateVal) && rateVal > 0 ? rateVal : undefined,
        minimum_duration_minutes: Math.max(15, Number(minDurationMinutes) || 30),
        maximum_duration_minutes: Math.max(30, Number(maxDurationMinutes) || 480),
        duration_increment_minutes: incrementMinutes,
        minimum_notice_minutes: Math.max(0, Number(minAdvanceNoticeMinutes) || 0),
        buffer_minutes: Math.max(0, Number(bufferMinutes) || 0),
        max_advance_days: Math.max(1, Math.min(365, Number(maxAdvanceDays) || 7)),
        operating_hours_start: operatingStart || null,
        operating_hours_end: operatingEnd || null,
        available_days: availableDays.length ? availableDays : [0, 1, 2, 3, 4, 5, 6],
      },
    });

    setSaving(false);

    if ((res as any).error) {
      setFeedback({ type: 'error', text: (res as any).error });
      return;
    }

    if (Array.isArray((res as any).conflicts) && (res as any).conflicts.length > 0) {
      setConflicts((res as any).conflicts);
    }

    setFeedback({
      type: 'success',
      text: enabled
        ? 'Quick Book (Park Now) settings saved & published in real time.'
        : 'Quick Book disabled for new instant arrivals. Existing confirmed bookings remain unaffected.',
    });
  }

  return (
    <div className="bg-surface rounded-card p-6 border border-border shadow-xs space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border pb-4">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-primary">
            <Zap className="w-3.5 h-3.5 text-amber-600" />
            <span>Quick Book (Park Now) Configuration</span>
          </div>
          <h3 className="text-base font-extrabold text-foreground mt-0.5">
            Instant Arrival Rules &amp; Bay Capacity
          </h3>
          <p className="text-xs text-muted-foreground">
            Control instant bookings, simultaneous bay capacity, turnaround buffer time, and operating hours.
          </p>
        </div>

        <div className="flex flex-col sm:items-end gap-1.5">
          <div className="flex items-center gap-2.5">
            <span
              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border ${
                initialSettings.admin_disabled
                  ? 'bg-red-50 text-red-700 border-red-200'
                  : enabled
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-slate-100 text-slate-700 border-slate-300'
              }`}
            >
              {initialSettings.admin_disabled
                ? 'Restricted by Admin'
                : enabled
                  ? 'Quick Book Active'
                  : 'Quick Book Off'}
            </span>

            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              disabled={Boolean(initialSettings.admin_disabled)}
              onClick={() => setEnabled((prev) => !prev)}
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-control border text-xs font-bold transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                enabled
                  ? 'bg-primary text-white border-primary hover:bg-primary-hover'
                  : 'bg-surface-muted text-foreground border-border hover:bg-surface'
              }`}
            >
              <span
                className={`w-7 h-4 rounded-full relative transition-colors ${
                  enabled ? 'bg-white/25' : 'bg-slate-300'
                }`}
              >
                <span
                  className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-transform ${
                    enabled ? 'left-3.5' : 'left-0.5'
                  }`}
                />
              </span>
              <span>{enabled ? 'Turn Off Quick Book' : 'Enable Quick Book'}</span>
            </button>
          </div>
          <p className="text-[11px] text-muted-foreground">
            {enabled
              ? 'Drivers can book & arrive immediately without advance scheduling.'
              : 'Instant arrivals are off. Drivers can only make advance scheduled bookings.'}
          </p>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-control text-xs flex items-center gap-2 border ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900 font-semibold'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {conflicts.length > 0 && (
        <div className="p-3.5 rounded-control bg-amber-50 border border-amber-300 text-amber-950 text-xs space-y-1">
          <div className="font-bold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-amber-700" />
            <span>Active / Upcoming Reservations Detected ({conflicts.length})</span>
          </div>
          <p>
            Disabling Quick Book or reducing capacity pauses NEW instant bookings while preserving existing confirmed reservations.
          </p>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-4">
        {!enabled ? (
          <div className="p-4 rounded-control bg-surface-muted/70 border border-border text-xs text-muted-foreground space-y-1">
            <p className="font-bold text-foreground">Quick Book (Instant Arrival) is currently turned off.</p>
            <p>
              Toggle <strong>Enable Quick Book</strong> above if you want drivers to find and book this space for immediate arrival, then save your changes.
            </p>
          </div>
        ) : (
        <>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-bold text-foreground mb-1 flex items-center gap-1">
              <Layers className="w-3.5 h-3.5 text-primary" />
              <span>Total Capacity (Bays)</span>
            </label>
            <input
              type="number"
              min={1}
              max={500}
              value={totalCapacity}
              onChange={(e) => setTotalCapacity(Number(e.target.value))}
              className="w-full px-3 py-2 text-xs rounded-control border border-border bg-surface-muted text-foreground font-semibold"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-foreground mb-1 flex items-center gap-1">
              <IndianRupee className="w-3.5 h-3.5 text-primary" />
              <span>Hourly Rate (₹/hr)</span>
            </label>
            <input
              type="number"
              min={1}
              value={hourlyRate}
              onChange={(e) => setHourlyRate(e.target.value)}
              className="w-full px-3 py-2 text-xs rounded-control border border-border bg-surface-muted text-foreground"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-foreground mb-1 flex items-center gap-1">
              <Clock className="w-3.5 h-3.5 text-primary" />
              <span>Max Advance Days</span>
            </label>
            <input
              type="number"
              min={1}
              max={365}
              value={maxAdvanceDays}
              onChange={(e) => setMaxAdvanceDays(Number(e.target.value))}
              className="w-full px-3 py-2 text-xs rounded-control border border-border bg-surface-muted text-foreground"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-foreground mb-1">
              Min Duration (Minutes)
            </label>
            <input
              type="number"
              min={15}
              max={720}
              step={15}
              value={minDurationMinutes}
              onChange={(e) => setMinDurationMinutes(Number(e.target.value))}
              className="w-full px-3 py-2 text-xs rounded-control border border-border bg-surface-muted text-foreground"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-foreground mb-1">
              Max Duration (Minutes)
            </label>
            <input
              type="number"
              min={30}
              max={1440}
              step={30}
              value={maxDurationMinutes}
              onChange={(e) => setMaxDurationMinutes(Number(e.target.value))}
              className="w-full px-3 py-2 text-xs rounded-control border border-border bg-surface-muted text-foreground"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-foreground mb-1">
              Duration Step Increment
            </label>
            <select
              value={incrementMinutes}
              onChange={(e) => setIncrementMinutes(Number(e.target.value))}
              className="w-full px-3 py-2 text-xs rounded-control border border-border bg-surface-muted text-foreground"
            >
              <option value={15}>15 minutes</option>
              <option value={30}>30 minutes</option>
              <option value={60}>60 minutes (Hourly)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-foreground mb-1">
              Minimum Advance Notice (Mins)
            </label>
            <input
              type="number"
              min={0}
              max={120}
              value={minAdvanceNoticeMinutes}
              onChange={(e) => setMinAdvanceNoticeMinutes(Number(e.target.value))}
              className="w-full px-3 py-2 text-xs rounded-control border border-border bg-surface-muted text-foreground"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-foreground mb-1">
              Turnaround Buffer Between Cars (Mins)
            </label>
            <input
              type="number"
              min={0}
              max={60}
              value={bufferMinutes}
              onChange={(e) => setBufferMinutes(Number(e.target.value))}
              className="w-full px-3 py-2 text-xs rounded-control border border-border bg-surface-muted text-foreground"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-bold text-foreground mb-1">Opens At</label>
              <input
                type="time"
                value={operatingStart}
                onChange={(e) => setOperatingStart(e.target.value)}
                className="w-full px-2.5 py-2 text-xs rounded-control border border-border bg-surface-muted text-foreground"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-foreground mb-1">Closes At</label>
              <input
                type="time"
                value={operatingEnd}
                onChange={(e) => setOperatingEnd(e.target.value)}
                className="w-full px-2.5 py-2 text-xs rounded-control border border-border bg-surface-muted text-foreground"
              />
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <span className="block text-xs font-bold text-foreground">Quick Book Operating Days</span>
          <div className="flex flex-wrap gap-2">
            {WEEKDAYS.map((d) => {
              const active = availableDays.includes(d.key);
              return (
                <button
                  key={d.key}
                  type="button"
                  onClick={() => toggleDay(d.key)}
                  className={`px-3 py-1.5 rounded-control text-xs font-bold border transition-colors ${
                    active
                      ? 'bg-primary text-white border-primary'
                      : 'bg-surface-muted text-muted-foreground border-border'
                  }`}
                >
                  {d.label}
                </button>
              );
            })}
          </div>
        </div>
        </>
        )}

        <div className="pt-2 border-t border-border flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shadow-xs transition-colors flex items-center gap-1.5 disabled:opacity-50"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>{saving ? 'Saving Quick Book Rules...' : 'Save Quick Book Settings'}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
