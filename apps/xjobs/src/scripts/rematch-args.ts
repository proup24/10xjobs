/** Argument parsing for `db:rematch`, kept apart so specs can import it. */
import { MATCH_BACKFILL_DAYS } from 'src/modules/matcher/config/matcher.config';

export type RematchSelector =
  | { all: true }
  | { days: number }
  | { jobIds: string[] };

export const REMATCH_USAGE =
  'usage: db:rematch -- --all | --days <n> | --job <id> [--job <id> ...]';

export function parseRematchArgs(rawArgv: readonly string[]): RematchSelector {
  const argv = rawArgv[0] === '--' ? rawArgv.slice(1) : rawArgv;
  let all = false;
  let days: number | undefined;
  const jobIds: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--all') all = true;
    else if (arg === '--days') {
      const raw = argv[++i];
      const n = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : NaN;
      if (!(n >= 1 && n <= MATCH_BACKFILL_DAYS))
        throw new Error(
          `--days needs a whole number from 1 to ${MATCH_BACKFILL_DAYS}`,
        );
      days = n;
    } else if (arg === '--job') {
      const id = argv[++i];
      if (id === undefined || id.startsWith('--'))
        throw new Error('--job needs an id');
      jobIds.push(id);
    } else throw new Error(`unknown argument: ${arg}`);
  }
  if ([all, days !== undefined, jobIds.length > 0].filter(Boolean).length > 1)
    throw new Error('--all, --days and --job cannot be combined');
  if (all) return { all };
  if (days !== undefined) return { days };
  if (jobIds.length === 0)
    throw new Error('pass --all or --days or at least one --job');
  return { jobIds };
}
