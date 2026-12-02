// "HH:mm" -> "h:mm AM/PM"
export function to12h(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

// filter out the time from datetime string
export function timeOf(iso: string): string {
  return to12h(iso.slice(11, 16));
}