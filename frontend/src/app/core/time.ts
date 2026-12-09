const CLOCK_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

// Late-night bedtimes from 00:00 through 03:00 represent next-day hours when wake-up is at/after 04:00
export const LATE_NIGHT_END_MINUTES = 180;
export const LATE_NIGHT_MIN_START_MINUTES = 240;

// "HH:mm" -> minutes since midnight (0..1439), or NaN if invalid
export function clockToMinutes(hhmm: string): number {
  if (!CLOCK_RE.test(hhmm)) return NaN;
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}

// Minutes since midnight (may exceed 1440 for next-day wrap) -> "HH:mm"
export function minutesToClock(totalMinutes: number): string {
  const wrapped = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(wrapped / 60)).padStart(2, '0')}:${String(wrapped % 60).padStart(2, '0')}`;
}

// Resolves active hours into monotonic minute bounds; returns null if invalid
export function activeHoursRange(hours: { start: string; end: string }): { start: number; end: number; nextDay: boolean } | null {
  const start = clockToMinutes(hours.start);
  const end = clockToMinutes(hours.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (end > start) return { start, end, nextDay: false };
  if (end <= LATE_NIGHT_END_MINUTES && start >= LATE_NIGHT_MIN_START_MINUTES) {
    return { start, end: end + 1440, nextDay: true };
  }
  return null;
}

export function isValidActiveHours(start: string, end: string): boolean {
  return activeHoursRange({ start, end }) !== null;
}

export function isLateNightEnd(start: string, end: string): boolean {
  return activeHoursRange({ start, end })?.nextDay ?? false;
}

// "HH:mm" -> "h:mm AM/PM"
export function to12h(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

// Format active hours range, labeling past-midnight bedtimes clearly
export function formatActiveHours(hours: { start: string; end: string }): string {
  const suffix = isLateNightEnd(hours.start, hours.end) ? ' (next day)' : '';
  return `${to12h(hours.start)} – ${to12h(hours.end)}${suffix}`;
}

// filter out the time from datetime string
export function timeOf(iso: string): string {
  return to12h(iso.slice(11, 16));
}