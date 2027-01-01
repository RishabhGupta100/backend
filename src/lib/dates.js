// Expiry dates are calendar dates, not moments in time, so they are kept as 'YYYY-MM-DD' strings.
const DAY = 86_400_000;
const toUtc = (iso) => Date.parse(`${iso}T00:00:00Z`);

export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

export function isTimezone(tz) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function todayIn(tz = DEFAULT_TIMEZONE, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export const addDays = (iso, days) => new Date(toUtc(iso) + days * DAY).toISOString().slice(0, 10);
export const daysBetween = (from, to) => Math.round((toUtc(to) - toUtc(from)) / DAY);

/** The same day some months later, or the last day of a shorter month. */
export function addMonths(iso, months) {
  const [year, month, day] = iso.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

/** The last moment of a day in India, where plans and coupons are sold. */
export const endOfDay = (iso) => new Date(`${iso}T23:59:59.999+05:30`);

export function isRealDate(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const ms = toUtc(iso);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === iso;
}

/**
 * Accepts 'YYYY-MM' or 'YYYY-MM-DD'. A strip that prints only month and year can be used until the
 * last day of that month, so an expiry month resolves to its last day and a manufacturing month to its first.
 */
export function resolvePrintedDate(value, edge) {
  if (!value) return null;
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
    const [year, month] = value.split('-').map(Number);
    const day = edge === 'end' ? new Date(Date.UTC(year, month, 0)).getUTCDate() : 1;
    return { date: `${value}-${String(day).padStart(2, '0')}`, precision: 'month' };
  }
  return isRealDate(value) ? { date: value, precision: 'day' } : null;
}
