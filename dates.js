// Date helpers. Expiry dates are plain "YYYY-MM-DD" strings in local time;
// all arithmetic is done in UTC so daylight-saving changes never shift a day.

export const DAY = 86_400_000;

export const iso = (y, m, d) =>
  `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export function todayISO() {
  const d = new Date();
  return iso(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

export function toUTC(s) {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

export const isISODate = (s) =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(toUTC(s));

export const daysUntil = (s) => Math.round((toUTC(s) - toUTC(todayISO())) / DAY);

export function addDays(s, n) {
  const t = new Date(toUTC(s) + n * DAY);
  return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

export const fmtDate = (s) =>
  new Date(toUTC(s)).toLocaleDateString(undefined, {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  });

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// "Remind me" periods: 3 → "3 days", 30 → "1 month", 365 → "1 year"
export function formatPeriod(days) {
  if (days < 30) return plural(days, 'day');
  if (days % 365 === 0) return plural(days / 365, 'year');
  return plural(Math.round(days / 30), 'month');
}

// Rough distance for list labels: "12 days", "5 months", "2.5 years"
export function formatSpan(days) {
  if (days < 60) return plural(days, 'day');
  if (days < 730) return plural(Math.round(days / 30.44), 'month');
  return `${(days / 365.25).toFixed(1).replace(/\.0$/, '')} years`;
}
