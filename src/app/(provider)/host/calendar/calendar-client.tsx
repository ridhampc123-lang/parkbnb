'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Calendar as CalendarIcon,
  Clock,
  Plus,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  X,
  Power,
  History,
  ShieldAlert,
} from 'lucide-react';
import {
  ParkingSpace,
  Booking,
  AvailabilityBlock,
  WeeklyScheduleRule,
  BookingHold,
  AvailabilityAuditLog,
  AvailabilityScheduleMode,
  AvailabilityBlockType,
} from '@/types/database';
import {
  ownerToggleQuickAvailabilityAction,
  ownerSaveWeeklyScheduleAction,
  ownerCreateBlockAction,
  ownerDeleteBlockAction,
} from '@/server/actions/availability-actions';
import { DEFAULT_PARKING_TIMEZONE, getLocalPartsInTimezone, localDateTimeToUtcIso } from '@/lib/availability/timezone';

interface HostCalendarClientProps {
  spaces: ParkingSpace[];
  initialBookings: Booking[];
  initialBlocks: AvailabilityBlock[];
  initialWeeklyRulesBySpace?: Record<string, WeeklyScheduleRule[]>;
  initialHoldsBySpace?: Record<string, BookingHold[]>;
  initialAuditLogsBySpace?: Record<string, AvailabilityAuditLog[]>;
  initialSelectedSpaceId?: string;
}

const WEEKDAYS = [
  { day: 1, label: 'Monday', short: 'Mon' },
  { day: 2, label: 'Tuesday', short: 'Tue' },
  { day: 3, label: 'Wednesday', short: 'Wed' },
  { day: 4, label: 'Thursday', short: 'Thu' },
  { day: 5, label: 'Friday', short: 'Fri' },
  { day: 6, label: 'Saturday', short: 'Sat' },
  { day: 0, label: 'Sunday', short: 'Sun' },
];

type EditableWindow = { start_time: string; end_time: string };
type EditableDaySchedule = {
  is_available: boolean;
  windows: EditableWindow[];
};

function buildEditableSchedule(rules: WeeklyScheduleRule[], mode: AvailabilityScheduleMode): Record<number, EditableDaySchedule> {
  const result: Record<number, EditableDaySchedule> = {};
  for (const wd of WEEKDAYS) {
    const dayRules = rules.filter((r) => r.day_of_week === wd.day);
    if (mode === 'every_day' && dayRules.length === 0) {
      result[wd.day] = { is_available: true, windows: [{ start_time: '00:00', end_time: '23:59' }] };
    } else if (dayRules.length > 0) {
      const enabled = dayRules.some((r) => r.is_enabled);
      result[wd.day] = {
        is_available: enabled,
        windows: dayRules
          .filter((r) => r.is_enabled)
          .map((r) => ({ start_time: r.start_time.slice(0, 5), end_time: r.end_time.slice(0, 5) })),
      };
      if (result[wd.day].windows.length === 0) {
        result[wd.day].windows = [{ start_time: '08:00', end_time: '20:00' }];
      }
    } else {
      result[wd.day] = { is_available: true, windows: [{ start_time: '08:00', end_time: '20:00' }] };
    }
  }
  return result;
}

export function HostCalendarClient({
  spaces: initialSpaces,
  initialBookings,
  initialBlocks,
  initialWeeklyRulesBySpace = {},
  initialHoldsBySpace = {},
  initialAuditLogsBySpace = {},
  initialSelectedSpaceId,
}: HostCalendarClientProps) {
  const router = useRouter();
  const [spaces, setSpaces] = useState<ParkingSpace[]>(initialSpaces);
  const [selectedSpaceId, setSelectedSpaceId] = useState<string>(
    initialSelectedSpaceId && initialSpaces.some((s) => s.id === initialSelectedSpaceId)
      ? initialSelectedSpaceId
      : initialSpaces[0]?.id || ''
  );

  const [blocks, setBlocks] = useState<AvailabilityBlock[]>(initialBlocks);
  const [weeklyRulesMap, setWeeklyRulesMap] = useState<Record<string, WeeklyScheduleRule[]>>(initialWeeklyRulesBySpace);
  const [auditLogsMap] = useState<Record<string, AvailabilityAuditLog[]>>(initialAuditLogsBySpace);

  const activeSpace = spaces.find((s) => s.id === selectedSpaceId) || spaces[0];
  const activeSpaceTimezone = activeSpace?.availability_timezone || DEFAULT_PARKING_TIMEZONE;

  // Weekly Schedule Editor state
  const [scheduleMode, setScheduleMode] = useState<AvailabilityScheduleMode>(
    activeSpace?.availability_schedule_mode || 'every_day'
  );
  const [timezone, setTimezone] = useState<string>(activeSpaceTimezone);
  const [daySchedules, setDaySchedules] = useState<Record<number, EditableDaySchedule>>(() =>
    buildEditableSchedule(
      activeSpace ? weeklyRulesMap[activeSpace.id] || [] : [],
      activeSpace?.availability_schedule_mode || 'every_day'
    )
  );

  // Calendar Month State
  const todayParts = getLocalPartsInTimezone(Date.now(), timezone);
  const [viewYear, setViewYear] = useState<number>(todayParts.year);
  const [viewMonth, setViewMonth] = useState<number>(todayParts.month); // 1..12
  const [selectedDayStr, setSelectedDayStr] = useState<string>(todayParts.dateStr);

  // Action feedback & modal state
  const [banner, setBanner] = useState<{ text: string; type: 'success' | 'warning' | 'error' } | null>(null);
  const [isSavingSchedule, setIsSavingSchedule] = useState(false);
  const [isTogglingStatus, setIsTogglingStatus] = useState(false);

  const [showBlockModal, setShowBlockModal] = useState(false);
  const [blockType, setBlockType] = useState<AvailabilityBlockType>('full_day');
  const [blockStartDate, setBlockStartDate] = useState(todayParts.dateStr);
  const [blockEndDate, setBlockEndDate] = useState(todayParts.dateStr);
  const [blockStartTime, setBlockStartTime] = useState('09:00');
  const [blockEndTime, setBlockEndTime] = useState('18:00');
  const [blockReason, setBlockReason] = useState('');
  const [blockPrivateNote, setBlockPrivateNote] = useState('');
  const [isSubmittingBlock, setIsSubmittingBlock] = useState(false);
  const [blockError, setBlockError] = useState<string | null>(null);

  const handleSelectSpace = (nextSpaceId: string) => {
    setSelectedSpaceId(nextSpaceId);
    const sp = spaces.find((s) => s.id === nextSpaceId);
    const nextMode = sp?.availability_schedule_mode || 'every_day';
    setScheduleMode(nextMode);
    setTimezone(sp?.availability_timezone || DEFAULT_PARKING_TIMEZONE);
    setDaySchedules(buildEditableSchedule(weeklyRulesMap[nextSpaceId] || [], nextMode));
    setBanner(null);
  };

  const spaceBookings = useMemo(
    () =>
      initialBookings.filter(
        (b) => (!activeSpace || b.space_id === activeSpace.id) && ['confirmed', 'active', 'hold_pending'].includes(b.status)
      ),
    [initialBookings, activeSpace]
  );

  const spaceBlocks = useMemo(
    () => blocks.filter((b) => (!activeSpace || b.space_id === activeSpace.id) && b.is_active !== false),
    [blocks, activeSpace]
  );

  const spaceHolds = useMemo(() => {
    if (!activeSpace) return [];
    const now = Date.now();
    return (initialHoldsBySpace[activeSpace.id] || []).filter((h) => h.is_active && new Date(h.expires_at).getTime() > now);
  }, [initialHoldsBySpace, activeSpace]);

  const spaceAuditLogs = useMemo(() => (activeSpace ? auditLogsMap[activeSpace.id] || [] : []), [auditLogsMap, activeSpace]);

  // Quick Open / Close
  const handleToggleQuickAvailability = async (target: 'open' | 'closed') => {
    if (!activeSpace) return;
    setIsTogglingStatus(true);
    setBanner(null);

    const res = await ownerToggleQuickAvailabilityAction({
      spaceId: activeSpace.id,
      availabilityStatus: target,
      reason: target === 'closed' ? 'Owner paused availability from calendar' : 'Owner reopened availability from calendar',
    });

    setIsTogglingStatus(false);

    if (res.error) {
      setBanner({ text: res.error, type: 'error' });
      return;
    }

    if (res.space) {
      setSpaces((prev) => prev.map((s) => (s.id === activeSpace.id ? { ...s, ...res.space! } : s)));
    }
    const conflicts = res.conflictingBookingsCount || 0;
    setBanner({
      text:
        target === 'closed'
          ? conflicts > 0
            ? `Listing closed to new bookings. ${conflicts} existing confirmed booking(s) remain active.`
            : 'Listing closed to new bookings immediately.'
          : 'Listing reopened! New bookings are checked against your weekly hours, active blocks, and existing reservations.',
      type: target === 'closed' && conflicts > 0 ? 'warning' : 'success',
    });
    router.refresh();
  };

  // Save Weekly Schedule
  const handleSaveSchedule = async () => {
    if (!activeSpace) return;
    setIsSavingSchedule(true);
    setBanner(null);

    const flattenedRules: Array<{ day_of_week: number; start_time: string; end_time: string; is_available: boolean }> = [];
    for (const wd of WEEKDAYS) {
      const cfg = daySchedules[wd.day];
      if (!cfg.is_available) {
        flattenedRules.push({
          day_of_week: wd.day,
          start_time: '00:00',
          end_time: '00:00',
          is_available: false,
        });
      } else {
        for (const win of cfg.windows) {
          flattenedRules.push({
            day_of_week: wd.day,
            start_time: win.start_time,
            end_time: win.end_time,
            is_available: true,
          });
        }
      }
    }

    const res = await ownerSaveWeeklyScheduleAction({
      spaceId: activeSpace.id,
      scheduleMode,
      timezone,
      rules: scheduleMode === 'every_day' ? [] : flattenedRules,
    });

    setIsSavingSchedule(false);

    if (res.error) {
      setBanner({ text: res.error, type: 'error' });
      return;
    }

    setSpaces((prev) =>
      prev.map((s) =>
        s.id === activeSpace.id
          ? {
              ...s,
              availability_schedule_mode: scheduleMode,
              availability_timezone: timezone,
              availability_updated_at: new Date().toISOString(),
            }
          : s
      )
    );
    if (res.rules) {
      setWeeklyRulesMap((prev) => ({ ...prev, [activeSpace.id]: res.rules! }));
    }

    setBanner({
      text:
        scheduleMode === 'every_day'
          ? 'Saved: Listing is set to Available Every Day (unless blocked or already booked).'
          : 'Custom weekly recurring schedule saved across the availability engine.',
      type: 'success',
    });
    router.refresh();
  };

  const handleDayToggle = (day: number) => {
    setDaySchedules((prev) => ({
      ...prev,
      [day]: { ...prev[day], is_available: !prev[day].is_available },
    }));
  };

  const handleWindowChange = (day: number, idx: number, field: 'start_time' | 'end_time', val: string) => {
    setDaySchedules((prev) => {
      const nextWin = [...prev[day].windows];
      nextWin[idx] = { ...nextWin[idx], [field]: val };
      return { ...prev, [day]: { ...prev[day], windows: nextWin } };
    });
  };

  const handleAddWindow = (day: number) => {
    setDaySchedules((prev) => ({
      ...prev,
      [day]: { ...prev[day], windows: [...prev[day].windows, { start_time: '14:00', end_time: '20:00' }] },
    }));
  };

  const handleRemoveWindow = (day: number, idx: number) => {
    setDaySchedules((prev) => {
      const next = prev[day].windows.filter((_, i) => i !== idx);
      return {
        ...prev,
        [day]: { ...prev[day], windows: next.length > 0 ? next : [{ start_time: '08:00', end_time: '20:00' }] },
      };
    });
  };

  // Block Creation
  const handleCreateBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSpace) return;
    setBlockError(null);

    let startIso = '';
    let endIso = '';

    if (blockType === 'full_day') {
      startIso = localDateTimeToUtcIso(blockStartDate, '00:00', timezone);
      endIso = localDateTimeToUtcIso(blockStartDate, '23:59', timezone);
    } else if (blockType === 'multi_day') {
      startIso = localDateTimeToUtcIso(blockStartDate, '00:00', timezone);
      endIso = localDateTimeToUtcIso(blockEndDate, '23:59', timezone);
    } else {
      startIso = localDateTimeToUtcIso(blockStartDate, blockStartTime, timezone);
      endIso = localDateTimeToUtcIso(blockEndDate, blockEndTime, timezone);
    }

    setIsSubmittingBlock(true);
    const res = await ownerCreateBlockAction({
      spaceId: activeSpace.id,
      startTime: startIso,
      endTime: endIso,
      blockType,
      reason: blockReason.trim() || 'Maintenance / Owner reserved',
      privateNote: blockPrivateNote.trim() || undefined,
    });
    setIsSubmittingBlock(false);

    if (res.error) {
      setBlockError(res.error);
      return;
    }

    if (res.block) {
      setBlocks((prev) => [...prev, res.block!]);
    }
    setShowBlockModal(false);
    setBlockReason('');
    setBlockPrivateNote('');
    setBanner({ text: 'Availability block added. Affected periods are now excluded from customer search.', type: 'success' });
    router.refresh();
  };

  const handleDeleteBlock = async (blockId: string) => {
    if (!confirm('Remove this availability block and restore eligibility (subject to weekly schedule & bookings)?')) {
      return;
    }
    const res = await ownerDeleteBlockAction(blockId);
    if (res.error) {
      setBanner({ text: res.error, type: 'error' });
      return;
    }
    setBlocks((prev) => prev.filter((b) => b.id !== blockId));
    setBanner({ text: 'Availability block removed.', type: 'success' });
    router.refresh();
  };

  // Build monthly calendar matrix
  const calendarDays = useMemo(() => {
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth, 0)).getUTCDate();
    const firstWeekday = new Date(Date.UTC(viewYear, viewMonth - 1, 1)).getUTCDay(); // 0=Sun..6=Sat
    const cells: Array<{
      dateStr: string;
      dayNum: number;
      status: 'past' | 'closed' | 'outside_schedule' | 'reserved' | 'held' | 'blocked' | 'available';
      bookingCount: number;
      holdCount: number;
      blockCount: number;
    } | null> = [];

    for (let i = 0; i < firstWeekday; i++) cells.push(null);

    const listingClosed =
      activeSpace?.availability_status === 'closed' || activeSpace?.admin_availability_override === 'force_closed';

    for (let day = 1; day <= daysInMonth; day++) {
      const mm = String(viewMonth).padStart(2, '0');
      const dd = String(day).padStart(2, '0');
      const dateStr = `${viewYear}-${mm}-${dd}`;
      const dayStartMs = new Date(localDateTimeToUtcIso(dateStr, '00:00', timezone)).getTime();
      const dayEndMs = new Date(localDateTimeToUtcIso(dateStr, '23:59', timezone)).getTime() + 60_000;
      const dow = new Date(Date.UTC(viewYear, viewMonth - 1, day)).getUTCDay();

      const dayBookings = spaceBookings.filter((b) => {
        const s = new Date(b.start_time).getTime();
        const e = new Date(b.end_time).getTime();
        return s < dayEndMs && e > dayStartMs && b.status !== 'hold_pending';
      });
      const dayHolds = [
        ...spaceHolds.filter((h) => new Date(h.start_time).getTime() < dayEndMs && new Date(h.end_time).getTime() > dayStartMs),
        ...spaceBookings.filter(
          (b) => b.status === 'hold_pending' && new Date(b.start_time).getTime() < dayEndMs && new Date(b.end_time).getTime() > dayStartMs
        ),
      ];
      const dayBlocks = spaceBlocks.filter(
        (blk) => new Date(blk.start_time).getTime() < dayEndMs && new Date(blk.end_time).getTime() > dayStartMs
      );

      let status: 'past' | 'closed' | 'outside_schedule' | 'reserved' | 'held' | 'blocked' | 'available' = 'available';
      if (dateStr < todayParts.dateStr) {
        status = 'past';
      } else if (dayBookings.length > 0) {
        status = 'reserved';
      } else if (dayHolds.length > 0) {
        status = 'held';
      } else if (dayBlocks.length > 0) {
        status = 'blocked';
      } else if (listingClosed) {
        status = 'closed';
      } else if (scheduleMode === 'custom_weekly' && !daySchedules[dow]?.is_available) {
        status = 'outside_schedule';
      }

      cells.push({
        dateStr,
        dayNum: day,
        status,
        bookingCount: dayBookings.length,
        holdCount: dayHolds.length,
        blockCount: dayBlocks.length,
      });
    }
    return cells;
  }, [viewYear, viewMonth, activeSpace, spaceBookings, spaceHolds, spaceBlocks, scheduleMode, daySchedules, timezone, todayParts.dateStr]);

  const monthTitle = new Date(Date.UTC(viewYear, viewMonth - 1, 15)).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
  });

  if (spaces.length === 0) {
    return (
      <div className="bg-surface rounded-card border border-border p-10 text-center space-y-2">
        <CalendarIcon className="w-8 h-8 text-muted-foreground mx-auto" />
        <h2 className="text-base font-bold text-foreground">No Parking Listings Found</h2>
        <p className="text-xs text-muted-foreground">Create a parking listing first to manage weekly hours and blocks.</p>
      </div>
    );
  }

  const isForceClosed = activeSpace?.admin_availability_override === 'force_closed';
  const isOwnerClosed = (activeSpace?.availability_status || 'open') === 'closed';

  return (
    <div className="space-y-6">
      {/* Header + Listing Switcher */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-foreground">Availability Control & Calendar</h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            Real-time open/close toggle, recurring weekly hours, blocked dates, and active holds.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={activeSpace?.id || ''}
            onChange={(e) => handleSelectSpace(e.target.value)}
            className="px-3.5 py-2 rounded-control border border-border bg-surface text-foreground text-xs font-semibold focus:ring-2 focus:ring-primary/20"
          >
            {spaces.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title} ({s.identifier})
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => {
              setBlockStartDate(selectedDayStr || todayParts.dateStr);
              setBlockEndDate(selectedDayStr || todayParts.dateStr);
              setBlockError(null);
              setShowBlockModal(true);
            }}
            className="px-4 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shadow-xs transition-colors flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>Block Dates / Hours</span>
          </button>
        </div>
      </div>

      {banner && (
        <div
          className={`p-3.5 rounded-card border text-xs font-semibold flex items-center justify-between gap-2 ${
            banner.type === 'error'
              ? 'bg-red-50 border-red-200 text-danger'
              : banner.type === 'warning'
                ? 'bg-amber-50 border-amber-200 text-amber-900'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Prominent Quick Open / Close Status Card */}
      {activeSpace && (
        <div className="bg-surface rounded-card border border-border p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xs">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full ${
                  isForceClosed
                    ? 'bg-red-100 text-red-800'
                    : isOwnerClosed
                      ? 'bg-amber-100 text-amber-900'
                      : 'bg-emerald-100 text-emerald-800'
                }`}
              >
                {isForceClosed
                  ? 'Admin Restricted (Force Closed)'
                  : isOwnerClosed
                    ? 'Closed for New Bookings'
                    : 'Open for New Bookings'}
              </span>
              <span className="text-xs font-semibold text-muted-foreground">
                Timezone: <strong className="text-foreground">{activeSpaceTimezone}</strong>
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              {activeSpace.availability_updated_at
                ? `Last availability update: ${new Date(activeSpace.availability_updated_at).toLocaleString('en-IN', {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}`
                : 'Initial default availability configuration active.'}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isForceClosed ? (
              <div className="text-xs font-semibold text-red-700 flex items-center gap-1.5 px-3 py-2 bg-red-50 rounded-control border border-red-200">
                <ShieldAlert className="w-4 h-4" />
                <span>Restricted by Admin</span>
              </div>
            ) : (
              <button
                type="button"
                disabled={isTogglingStatus}
                onClick={() => handleToggleQuickAvailability(isOwnerClosed ? 'open' : 'closed')}
                className={`px-4 py-2 rounded-control text-xs font-bold flex items-center gap-1.5 transition-colors shadow-xs ${
                  isOwnerClosed
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    : 'bg-amber-600 hover:bg-amber-700 text-white'
                }`}
              >
                <Power className="w-3.5 h-3.5" />
                <span>{isOwnerClosed ? 'Reopen Listing' : 'Temporarily Close Listing'}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Two-Column Grid: Calendar + Weekly Schedule Editor */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Monthly Calendar Grid */}
        <div className="lg:col-span-7 bg-surface rounded-card border border-border p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
              <CalendarIcon className="w-4 h-4 text-primary" />
              <span>Monthly Availability Calendar</span>
            </h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (viewMonth === 1) {
                    setViewMonth(12);
                    setViewYear((y) => y - 1);
                  } else {
                    setViewMonth((m) => m - 1);
                  }
                }}
                className="p-1.5 rounded-control border border-border hover:bg-surface-muted"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-xs font-bold min-w-[115px] text-center">{monthTitle}</span>
              <button
                type="button"
                onClick={() => {
                  if (viewMonth === 12) {
                    setViewMonth(1);
                    setViewYear((y) => y + 1);
                  } else {
                    setViewMonth((m) => m + 1);
                  }
                }}
                className="p-1.5 rounded-control border border-border hover:bg-surface-muted"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-bold uppercase text-muted-foreground">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
              <div key={d} className="py-1">
                {d}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1.5">
            {calendarDays.map((cell, idx) => {
              if (!cell) return <div key={`empty-${idx}`} className="h-14 rounded-control bg-transparent" />;

              const statusStyles: Record<string, string> = {
                available: 'bg-emerald-50/70 border-emerald-200 text-emerald-950 hover:border-emerald-400',
                closed: 'bg-red-50 border-red-200 text-red-900',
                outside_schedule: 'bg-zinc-100 border-zinc-200 text-zinc-500',
                reserved: 'bg-blue-50 border-blue-300 text-blue-950',
                held: 'bg-purple-50 border-purple-300 text-purple-900',
                blocked: 'bg-slate-200/80 border-slate-300 text-slate-800',
                past: 'bg-surface-muted/40 border-border/40 text-muted-foreground opacity-60',
              };

              const isSelected = selectedDayStr === cell.dateStr;

              return (
                <button
                  key={cell.dateStr}
                  type="button"
                  onClick={() => setSelectedDayStr(cell.dateStr)}
                  className={`h-14 rounded-control border p-1.5 flex flex-col justify-between text-left transition-all ${statusStyles[cell.status]} ${
                    isSelected ? 'ring-2 ring-primary' : ''
                  }`}
                >
                  <span className="text-[11px] font-bold">{cell.dayNum}</span>
                  <div className="text-[9px] font-semibold truncate leading-tight">
                    {cell.bookingCount > 0
                      ? `${cell.bookingCount} booked`
                      : cell.holdCount > 0
                        ? 'Held'
                        : cell.blockCount > 0
                          ? 'Blocked'
                          : cell.status === 'closed'
                            ? 'Closed'
                            : cell.status === 'outside_schedule'
                              ? 'Day Off'
                              : cell.status === 'available'
                                ? 'Open'
                                : 'Past'}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Legend */}
          <div className="flex flex-wrap gap-3 pt-2 border-t border-border text-[10px] font-medium text-muted-foreground">
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-emerald-200 border border-emerald-400" /> Available
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-blue-200 border border-blue-400" /> Reserved
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-purple-200 border border-purple-400" /> Held (10m)
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-slate-300 border border-slate-400" /> Blocked
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-zinc-200 border border-zinc-400" /> Closed Weekday
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-red-200 border border-red-400" /> Listing Closed
            </span>
          </div>
        </div>

        {/* Weekly Recurring Schedule Editor */}
        <div className="lg:col-span-5 bg-surface rounded-card border border-border p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div>
              <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
                <Clock className="w-4 h-4 text-primary" />
                <span>Weekly Recurring Schedule</span>
              </h2>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Define regular days & hours when drivers can reserve.
              </p>
            </div>
          </div>

          {/* Mode Selector */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setScheduleMode('every_day')}
              className={`p-2.5 rounded-control border text-left text-xs font-bold transition-colors ${
                scheduleMode === 'every_day'
                  ? 'bg-primary-soft border-primary text-primary'
                  : 'bg-surface-muted border-border text-foreground'
              }`}
            >
              Available Every Day
              <span className="block text-[10px] font-normal text-muted-foreground mt-0.5">
                24×7 except blocks & bookings
              </span>
            </button>
            <button
              type="button"
              onClick={() => setScheduleMode('custom_weekly')}
              className={`p-2.5 rounded-control border text-left text-xs font-bold transition-colors ${
                scheduleMode === 'custom_weekly'
                  ? 'bg-primary-soft border-primary text-primary'
                  : 'bg-surface-muted border-border text-foreground'
              }`}
            >
              Custom Weekly Hours
              <span className="block text-[10px] font-normal text-muted-foreground mt-0.5">
                Choose days & multiple windows
              </span>
            </button>
          </div>

          {scheduleMode === 'custom_weekly' && (
            <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-1">
              {WEEKDAYS.map((wd) => {
                const cfg = daySchedules[wd.day];
                return (
                  <div key={wd.day} className="p-2.5 rounded-control border border-border bg-surface-muted/40 space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="flex items-center gap-2 text-xs font-bold text-foreground cursor-pointer">
                        <input
                          type="checkbox"
                          checked={cfg.is_available}
                          onChange={() => handleDayToggle(wd.day)}
                          className="rounded border-border text-primary focus:ring-primary"
                        />
                        <span>{wd.label}</span>
                      </label>
                      {cfg.is_available ? (
                        <button
                          type="button"
                          onClick={() => handleAddWindow(wd.day)}
                          className="text-[10px] font-bold text-primary hover:underline"
                        >
                          + Add Window
                        </button>
                      ) : (
                        <span className="text-[10px] font-semibold text-muted-foreground uppercase">Closed</span>
                      )}
                    </div>

                    {cfg.is_available && (
                      <div className="space-y-1.5">
                        {cfg.windows.map((win, idx) => (
                          <div key={idx} className="flex items-center gap-2">
                            <input
                              type="time"
                              value={win.start_time}
                              onChange={(e) => handleWindowChange(wd.day, idx, 'start_time', e.target.value)}
                              className="px-2 py-1 text-xs rounded-control border border-border bg-surface"
                            />
                            <span className="text-xs text-muted-foreground">to</span>
                            <input
                              type="time"
                              value={win.end_time}
                              onChange={(e) => handleWindowChange(wd.day, idx, 'end_time', e.target.value)}
                              className="px-2 py-1 text-xs rounded-control border border-border bg-surface"
                            />
                            {cfg.windows.length > 1 && (
                              <button
                                type="button"
                                onClick={() => handleRemoveWindow(wd.day, idx)}
                                className="p-1 text-muted-foreground hover:text-danger"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <button
            type="button"
            disabled={isSavingSchedule}
            onClick={handleSaveSchedule}
            className="w-full py-2.5 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control transition-colors"
          >
            {isSavingSchedule ? 'Saving Schedule...' : 'Save Weekly Schedule'}
          </button>
        </div>
      </div>

      {/* Upcoming Bookings, Active Holds, Blocks & History */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Blocks & Bookings */}
        <div className="bg-surface rounded-card border border-border p-4 sm:p-5 space-y-4">
          <h2 className="text-sm font-bold text-foreground uppercase tracking-wider">
            Active Blocks ({spaceBlocks.length}), Bookings ({spaceBookings.length}) & Holds ({spaceHolds.length})
          </h2>

          {spaceHolds.map((h) => (
            <div key={h.id} className="p-3 rounded-control border border-purple-200 bg-purple-50/70 text-xs space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-bold text-purple-900">Temporary Checkout Hold (10-min lock)</span>
                <span className="text-[10px] font-mono text-purple-700">
                  Expires {new Date(h.expires_at).toLocaleTimeString([], { timeStyle: 'short' })}
                </span>
              </div>
              <p className="text-muted-foreground">
                {new Date(h.start_time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} →{' '}
                {new Date(h.end_time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
              </p>
            </div>
          ))}

          {spaceBookings.map((b) => (
            <div key={b.id} className="p-3 rounded-control border border-blue-200 bg-blue-50/60 text-xs space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-blue-950">
                    {b.booking_reference} • {b.status.toUpperCase()}
                  </span>
                  <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-cyan-50 text-cyan-900 border border-cyan-200">
                    Driver ID: {b.customer_public_id || 'PBN-C-VERIFIED'}
                  </span>
                </div>
                <span className="font-mono font-bold text-foreground">₹{b.provider_payout_amount.toFixed(0)}</span>
              </div>
              <p className="text-muted-foreground">
                {new Date(b.start_time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} →{' '}
                {new Date(b.end_time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
              </p>
            </div>
          ))}

          {spaceBlocks.length === 0 && spaceBookings.length === 0 && spaceHolds.length === 0 && (
            <div className="py-8 text-center text-xs text-muted-foreground">
              <CheckCircle2 className="w-6 h-6 text-emerald-600 mx-auto mb-1" />
              No upcoming bookings, holds, or blocks on this listing.
            </div>
          )}

          {spaceBlocks.map((blk) => (
            <div key={blk.id} className="p-3 rounded-control border border-slate-300 bg-slate-50 flex items-start justify-between gap-2 text-xs">
              <div className="space-y-0.5">
                <span className="font-bold text-foreground block">{blk.reason}</span>
                {blk.private_note && (
                  <span className="text-[11px] text-slate-600 italic block">Private note: {blk.private_note}</span>
                )}
                <span className="text-[11px] text-muted-foreground block">
                  {new Date(blk.start_time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} →{' '}
                  {new Date(blk.end_time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
                </span>
              </div>
              <button
                type="button"
                onClick={() => handleDeleteBlock(blk.id)}
                className="px-2.5 py-1 text-[11px] font-bold text-danger border border-red-200 rounded-control hover:bg-red-50 shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>

        {/* Availability Audit History */}
        <div className="bg-surface rounded-card border border-border p-4 sm:p-5 space-y-3">
          <h2 className="text-sm font-bold text-foreground uppercase tracking-wider flex items-center gap-2">
            <History className="w-4 h-4 text-primary" />
            <span>Availability Change History</span>
          </h2>
          {spaceAuditLogs.length === 0 ? (
            <p className="text-xs text-muted-foreground py-6 text-center">No recent availability changes recorded yet.</p>
          ) : (
            <div className="space-y-2 max-h-[340px] overflow-y-auto">
              {spaceAuditLogs.map((log) => (
                <div key={log.id} className="p-2.5 rounded-control border border-border/70 bg-surface-muted/40 text-xs space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-foreground">{log.action_type.replace(/_/g, ' ')}</span>
                    <span className="text-[10px] text-muted-foreground">
                      {new Date(log.created_at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}
                    </span>
                  </div>
                  {log.reason && <p className="text-[11px] text-muted-foreground">{log.reason}</p>}
                  <span className="text-[10px] uppercase font-semibold text-primary">Actor: {log.actor_role}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Create Block Modal */}
      {showBlockModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-surface rounded-t-2xl sm:rounded-card p-5 sm:p-6 max-w-md w-full border-t sm:border border-border shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h3 className="text-base font-bold text-foreground">Block Dates or Time Window</h3>
              <button type="button" onClick={() => setShowBlockModal(false)} className="p-1 text-muted-foreground hover:bg-surface-muted rounded-control">
                <X className="w-5 h-5" />
              </button>
            </div>

            {blockError && (
              <div className="p-3 bg-red-50 text-danger text-xs rounded-control border border-red-200 font-semibold flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{blockError}</span>
              </div>
            )}

            <form onSubmit={handleCreateBlock} className="space-y-3.5">
              <div>
                <label className="block text-xs font-bold text-foreground mb-1">Block Type</label>
                <div className="grid grid-cols-3 gap-2">
                  {(['full_day', 'time_range', 'multi_day'] as AvailabilityBlockType[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setBlockType(t)}
                      className={`py-2 px-2 rounded-control border text-xs font-bold ${
                        blockType === t
                          ? 'bg-primary-soft border-primary text-primary'
                          : 'bg-surface-muted border-border text-foreground'
                      }`}
                    >
                      {t === 'full_day' ? 'Full Day' : t === 'time_range' ? 'Time Range' : 'Multi-Day'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-foreground mb-1">Start Date</label>
                  <input
                    type="date"
                    value={blockStartDate}
                    onChange={(e) => {
                      setBlockStartDate(e.target.value);
                      if (blockType === 'full_day' || e.target.value > blockEndDate) {
                        setBlockEndDate(e.target.value);
                      }
                    }}
                    required
                    className="w-full px-3 py-2 rounded-control border border-border bg-surface text-xs"
                  />
                </div>
                {blockType !== 'full_day' && (
                  <div>
                    <label className="block text-xs font-bold text-foreground mb-1">End Date</label>
                    <input
                      type="date"
                      value={blockEndDate}
                      min={blockStartDate}
                      onChange={(e) => setBlockEndDate(e.target.value)}
                      required
                      className="w-full px-3 py-2 rounded-control border border-border bg-surface text-xs"
                    />
                  </div>
                )}
              </div>

              {blockType === 'time_range' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-foreground mb-1">Start Time ({timezone})</label>
                    <input
                      type="time"
                      value={blockStartTime}
                      onChange={(e) => setBlockStartTime(e.target.value)}
                      required
                      className="w-full px-3 py-2 rounded-control border border-border bg-surface text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-foreground mb-1">End Time ({timezone})</label>
                    <input
                      type="time"
                      value={blockEndTime}
                      onChange={(e) => setBlockEndTime(e.target.value)}
                      required
                      className="w-full px-3 py-2 rounded-control border border-border bg-surface text-xs"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-foreground mb-1">Owner Block Title / Reason</label>
                <input
                  type="text"
                  value={blockReason}
                  onChange={(e) => setBlockReason(e.target.value)}
                  placeholder="e.g. Society painting / Personal guest vehicle"
                  className="w-full px-3 py-2 rounded-control border border-border bg-surface text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-foreground mb-1">
                  Private Owner Note <span className="text-[10px] font-normal text-muted-foreground">(Hidden from customers)</span>
                </label>
                <input
                  type="text"
                  value={blockPrivateNote}
                  onChange={(e) => setBlockPrivateNote(e.target.value)}
                  placeholder="Internal note for your reference"
                  className="w-full px-3 py-2 rounded-control border border-border bg-surface text-xs"
                />
              </div>

              <button
                type="submit"
                disabled={isSubmittingBlock}
                className="w-full py-2.5 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control"
              >
                {isSubmittingBlock ? 'Validating & Saving Block...' : 'Save Availability Block'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
