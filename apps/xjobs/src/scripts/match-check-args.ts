/** Argument parsing for `db:match-check`, kept apart so specs can import it. */

export const MATCH_CHECK_USAGE = 'usage: db:match-check -- [--recompute <n>]';

/** `recompute` is 0 when the flag is not given. */
export function parseMatchCheckArgs(rawArgv: readonly string[]): {
  recompute: number;
} {
  const argv = rawArgv[0] === '--' ? rawArgv.slice(1) : rawArgv;
  let recompute = 0;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg !== '--recompute') throw new Error(`unknown argument: ${arg}`);
    const raw = argv[++i];
    if (raw === undefined || !/^[1-9]\d{0,5}$/.test(raw))
      throw new Error('--recompute needs a whole number from 1 to 999999');
    recompute = Number(raw);
  }
  return { recompute };
}
