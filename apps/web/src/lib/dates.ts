/** A day as the app shows it ("6 Dec 2026"): a fixed locale, in UTC, so the server and every browser agree. */
export const formatDay = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(iso));

/** A day with its weekday ("Friday, 4 Dec 2026"), in UTC like `formatDay`. */
export const formatWeekdayDay = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(iso));
