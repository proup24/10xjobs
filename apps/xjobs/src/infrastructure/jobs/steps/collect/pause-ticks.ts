import { Channel } from 'src/common/enums';
import type { SearchScope } from 'src/modules/activity';
import { channelJobsConfig } from './config';

/** The channel whose schedule sets how many ticks a scope's pause waits for. */
export const COUNTED_CHANNEL: Record<SearchScope, Channel> = {
  board: Channel.LINKEDIN_JOB_BOARD,
  indeed: Channel.INDEED,
  posts: Channel.LINKEDIN_POSTS,
};

const HOUR_MS = 3_600_000;
/** Monday 2026-12-14 00:00 UTC; the span is Monday and Tuesday local time. */
const REFERENCE_START = Date.UTC(2026, 11, 14);
const WEEKDAYS: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/** The values one cron field allows within [min, max]; throws on syntax it cannot read. */
function parseField(field: string, min: number, max: number): Set<number> {
  const allowed = new Set<number>();
  for (const part of field.split(',')) {
    const match = /^(\*|\d+|\d+-\d+)(?:\/(\d+))?$/.exec(part);
    if (!match) throw new Error(`Unsupported cron field "${field}"`);
    const [, range, stepText] = match;
    let from: number;
    let to: number;
    if (range === '*') {
      from = min;
      to = max;
    } else if (range.includes('-')) {
      [from, to] = range.split('-').map(Number);
    } else {
      from = Number(range);
      to = stepText ? max : from;
    }
    const step = stepText ? Number(stepText) : 1;
    if (step < 1 || from < min || to > max || from > to) {
      throw new Error(`Unsupported cron field "${field}"`);
    }
    for (let value = from; value <= to; value += step) allowed.add(value);
  }
  return allowed;
}

/**
 * How many times a cron pattern fires in 48 hours that start on a Monday
 * midnight in its timezone (Monday and Tuesday, so weekday-only schedules
 * count two full days). The minute must be 0.
 */
export function firingsIn48WeekdayHours(schedule: {
  pattern: string;
  timezone: string;
}): number {
  const fields = schedule.pattern.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`Unsupported cron pattern "${schedule.pattern}"`);
  }
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
  if (minute !== '0') {
    throw new Error(`Cron minute must be 0: "${schedule.pattern}"`);
  }
  const hours = parseField(hour, 0, 23);
  const days = parseField(dayOfMonth, 1, 31);
  const months = parseField(month, 1, 12);
  const weekdays = new Set(
    [...parseField(dayOfWeek, 0, 7)].map((day) => day % 7),
  );
  const anyDay = dayOfMonth === '*';
  const anyWeekday = dayOfWeek === '*';

  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: schedule.timezone,
    hourCycle: 'h23',
    hour: 'numeric',
    day: 'numeric',
    month: 'numeric',
    weekday: 'short',
  });

  let count = 0;
  // Walk a wide span of UTC hours and keep the local Monday and Tuesday.
  for (let offset = -24; offset < 72; offset += 1) {
    const at = new Date(REFERENCE_START + offset * HOUR_MS);
    const parts: Record<string, string> = {};
    for (const part of format.formatToParts(at)) parts[part.type] = part.value;
    const weekday = WEEKDAYS[parts.weekday];
    const localDay = Number(parts.day);
    // Only Monday 2026-12-14 and Tuesday 2026-12-15 local time.
    if (
      !(
        (weekday === 1 || weekday === 2) &&
        (localDay === 14 || localDay === 15)
      )
    ) {
      continue;
    }
    if (!hours.has(Number(parts.hour))) continue;
    if (!months.has(Number(parts.month))) continue;
    const dayMatch = days.has(localDay);
    const weekdayMatch = weekdays.has(weekday);
    // Cron: when both day fields are restricted, either one matching fires.
    const dayOk =
      anyDay && anyWeekday
        ? true
        : anyDay
          ? weekdayMatch
          : anyWeekday
            ? dayMatch
            : dayMatch || weekdayMatch;
    if (dayOk) count += 1;
  }
  return count;
}

/** Clean ticks a scope waits for before it pauses: its channel's firings in 48 weekday hours. */
export function pauseTicks(): Record<SearchScope, number> {
  const ticks = {} as Record<SearchScope, number>;
  for (const scope of Object.keys(COUNTED_CHANNEL) as SearchScope[]) {
    ticks[scope] = firingsIn48WeekdayHours(
      channelJobsConfig[COUNTED_CHANNEL[scope]].schedule,
    );
  }
  return ticks;
}
