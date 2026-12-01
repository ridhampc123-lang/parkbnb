/**
 * Timezone-aware date & schedule math helpers.
 * Converts local wall-clock dates/times in a listing's IANA timezone (e.g. 'Asia/Kolkata')
 * to UTC timestamps and splits UTC intervals into local day segments cleanly.
 */

export const DEFAULT_PARKING_TIMEZONE = 'Asia/Kolkata';

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  const tz = timeZone || DEFAULT_PARKING_TIMEZONE;
  let fmt = formatterCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      weekday: 'short',
    });
    formatterCache.set(tz, fmt);
  }
  return fmt;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dayOfWeek: number; // 0 = Sun ... 6 = Sat
  minutesFromMidnight: number;
  dateStr: string; // YYYY-MM-DD
}

/**
 * Extracts exact local date/time parts of a UTC epoch timestamp in a given IANA timezone.
 */
export function getLocalPartsInTimezone(utcMs: number, timeZone = DEFAULT_PARKING_TIMEZONE): LocalDateTimeParts {
  const fmt = getFormatter(timeZone);
  const parts = fmt.formatToParts(new Date(utcMs));
  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour) % 24;
  const minute = Number(map.minute);
  const second = Number(map.second);
  const dayOfWeek = WEEKDAY_MAP[map.weekday] ?? new Date(utcMs).getUTCDay();

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dayOfWeek,
    minutesFromMidnight: hour * 60 + minute,
    dateStr: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

/**
 * Converts a local wall-clock date ('YYYY-MM-DD') and time ('HH:MM') in the listing's timezone
 * into a canonical UTC Date ISO string.
 * Handles DST transitions and fixed-offset timezones like Asia/Kolkata (+05:30).
 */
export function localDateTimeToUtcIso(
  dateStr: string,
  timeStr: string,
  timeZone = DEFAULT_PARKING_TIMEZONE
): string {
  const [yStr, mStr, dStr] = dateStr.split('-');
  const [hhStr, mmStr] = timeStr.split(':');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const hour = Number(hhStr || 0);
  const minute = Number(mmStr || 0);

  if ([year, month, day, hour, minute].some((n) => isNaN(n))) {
    return new Date(`${dateStr}T${timeStr}:00Z`).toISOString();
  }

  // Initial UTC guess matching the wall clock digits
  const wallUtcGuess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  // Inspect what wall clock digits that guess produces in `timeZone`
  const parts = getLocalPartsInTimezone(wallUtcGuess, timeZone);
  const interpretedAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0, 0);
  const offsetMs = interpretedAsUtc - wallUtcGuess;

  // Adjust by the timezone offset
  let candidateUtc = wallUtcGuess - offsetMs;
  // Second pass handles rare DST jump boundaries
  const check = getLocalPartsInTimezone(candidateUtc, timeZone);
  const checkAsUtc = Date.UTC(check.year, check.month - 1, check.day, check.hour, check.minute, 0, 0);
  const delta = wallUtcGuess - checkAsUtc;
  if (delta !== 0) {
    candidateUtc += delta;
  }

  return new Date(candidateUtc).toISOString();
}

/**
 * Parses 'HH:MM' or 'HH:MM:SS' into minutes from midnight [0..1440].
 */
export function parseTimeToMinutes(timeStr: string): number {
  const [hStr, mStr] = (timeStr || '00:00').split(':');
  const h = Number(hStr || 0);
  const m = Number(mStr || 0);
  if (h === 24 && m === 0) return 1440;
  return Math.max(0, Math.min(1440, h * 60 + m));
}

export interface LocalDaySegment {
  dateStr: string;
  dayOfWeek: number;
  startMinute: number;
  endMinute: number;
}

/**
 * Splits a UTC time interval [startMs, endMs] into per-day local segments in `timeZone`.
 * Correctly handles same-day, overnight (midnight-crossing), and multi-day spans.
 */
export function splitIntervalIntoLocalDays(
  startMs: number,
  endMs: number,
  timeZone = DEFAULT_PARKING_TIMEZONE
): LocalDaySegment[] {
  if (endMs <= startMs) return [];

  const segments: LocalDaySegment[] = [];
  let cursorMs = startMs;

  // Guard against unreasonable multi-year spans
  let safetyCounter = 0;
  while (cursorMs < endMs && safetyCounter < 400) {
    safetyCounter++;
    const localStart = getLocalPartsInTimezone(cursorMs, timeZone);

    // Find midnight of the next local day in UTC
    const nextLocalDateUtcGuess = Date.UTC(localStart.year, localStart.month - 1, localStart.day + 1, 0, 0, 0, 0);
    const nextDayIso = localDateTimeToUtcIso(
      `${new Date(nextLocalDateUtcGuess).getUTCFullYear()}-${String(new Date(nextLocalDateUtcGuess).getUTCMonth() + 1).padStart(2, '0')}-${String(new Date(nextLocalDateUtcGuess).getUTCDate()).padStart(2, '0')}`,
      '00:00',
      timeZone
    );
    const nextMidnightMs = new Date(nextDayIso).getTime();
    const segmentEndMs = Math.min(endMs, nextMidnightMs);

    const startMin = localStart.minutesFromMidnight;
    let endMin: number;
    if (segmentEndMs >= nextMidnightMs) {
      endMin = 1440;
    } else {
      const localEnd = getLocalPartsInTimezone(segmentEndMs, timeZone);
      endMin = localEnd.dateStr === localStart.dateStr
        ? localEnd.minutesFromMidnight
        : 1440;
      if (localEnd.second > 0 && endMin < 1440) {
        endMin += 1;
      }
    }

    if (endMin > startMin) {
      segments.push({
        dateStr: localStart.dateStr,
        dayOfWeek: localStart.dayOfWeek,
        startMinute: startMin,
        endMinute: endMin,
      });
    }

    cursorMs = nextMidnightMs;
  }

  return segments;
}
