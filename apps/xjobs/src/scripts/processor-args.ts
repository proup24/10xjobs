import type { ReprocessFilter } from 'src/modules/processor/repositories/processor.repository';
import { LIST_NAMES, type ListName } from 'src/modules/processor/vocab/lists';

/** Argument parsing for `db:reprocess`, `db:vocab` and `processor:eval`, kept apart so specs can import it. */
/** pnpm forwards the `--` of `pnpm run x -- args`; drop one. */
const withoutLeadingSeparator = (argv: readonly string[]) =>
  argv[0] === '--' ? argv.slice(1) : argv;

export function parseReprocessArgs(
  rawArgv: readonly string[],
): ReprocessFilter {
  const argv = withoutLeadingSeparator(rawArgv);
  const filter: ReprocessFilter = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--all-in-scope') filter.allInScope = true;
    else if (arg === '--null-status') filter.nullStatus = true;
    else if (arg === '--failed') filter.failed = true;
    else if (arg === '--matched') filter.matched = true;
    else if (arg === '--job') {
      const id = argv[++i];
      if (id === undefined || id.startsWith('--'))
        throw new Error('--job needs an id');
      (filter.jobIds ??= []).push(id);
    } else throw new Error(`unknown argument: ${arg}`);
  }
  if (
    !filter.allInScope &&
    !filter.nullStatus &&
    !filter.failed &&
    !filter.matched &&
    !filter.jobIds
  )
    throw new Error(
      'pass at least one of --all-in-scope, --null-status, --failed, --matched, --job',
    );
  return filter;
}

export type VocabCommand =
  | { list: ListName | 'cities'; action: 'list' }
  | {
      list: ListName | 'cities';
      action: 'approve' | 'reject';
      code: string;
      /** `techTags approve <code> --language`: a general-purpose programming language. */
      language?: true;
      /** `techTags approve <code> --implies a,b`: approved languages the framework implies. */
      implies?: string[];
    }
  | { list: 'cities'; action: 'alias'; code: string; spelling: string }
  | { list: ListName; action: 'alias'; code: string; to: string };

export function parseVocabArgs(rawArgv: readonly string[]): VocabCommand {
  const [list, action, code, ...rest] = withoutLeadingSeparator(rawArgv);
  if (list !== 'cities' && !LIST_NAMES.includes(list as ListName))
    throw new Error(
      `unknown list: ${list ?? '(none)'}; use one of ${[...LIST_NAMES, 'cities'].join(', ')}`,
    );
  const named = list as ListName | 'cities';
  if (action === 'list') {
    if (code !== undefined) throw new Error(`unexpected argument: ${code}`);
    return { list: named, action };
  }
  if (action === 'approve' || action === 'reject' || action === 'alias') {
    if (code === undefined || code.startsWith('--'))
      throw new Error(
        `${action} needs a ${named === 'cities' ? 'city id' : 'code'}`,
      );
    if (action !== 'alias') {
      const tagApprove = named === 'techTags' && action === 'approve';
      const language = tagApprove && rest[0] === '--language';
      const hasImplies = tagApprove && rest[0] === '--implies';
      const used = language || hasImplies ? 1 : 0;
      if (hasImplies) {
        const codes = (rest[1] ?? '')
          .split(',')
          .map((c) => c.trim())
          .filter((c) => c !== '');
        if (codes.length === 0 || rest[1]?.startsWith('--'))
          throw new Error('--implies needs one or more codes, like a,b');
        const extra = rest.slice(2);
        if (extra.length > 0)
          throw new Error(
            extra[0] === '--language'
              ? '--language and --implies exclude each other'
              : `unexpected argument: ${extra[0]}`,
          );
        return { list: named, action, code, implies: codes };
      }
      const extra = rest.slice(used);
      if (tagApprove && extra[0] === '--implies')
        throw new Error('--language and --implies exclude each other');
      if (extra.length > 0) throw new Error(`unexpected argument: ${extra[0]}`);
      return language
        ? { list: named, action, code, language }
        : { list: named, action, code };
    }
    if (named === 'cities') {
      if (rest[0] !== '--as' || !rest[1]?.trim())
        throw new Error('alias needs --as "<spelling>"');
      if (rest.length > 2) throw new Error(`unexpected argument: ${rest[2]}`);
      return { list: 'cities', action, code, spelling: rest[1] };
    }
    if (rest[0] !== '--to' || rest[1] === undefined)
      throw new Error('alias needs --to <approved code>');
    if (rest.length > 2) throw new Error(`unexpected argument: ${rest[2]}`);
    return { list: named as ListName, action, code, to: rest[1] };
  }
  throw new Error(
    `unknown action: ${action ?? '(none)'}; use list, approve, reject or alias`,
  );
}

/** What `processor:eval` runs: the listing set, or the post set with `--posts`. */
export interface EvalArgs {
  posts: boolean;
  generator?: string;
  /** With `--posts`: 0-based indices into the post golden set to run, in the order given, without repeats. */
  cases?: number[];
}

export function parseEvalArgs(rawArgv: readonly string[]): EvalArgs {
  const argv = withoutLeadingSeparator(rawArgv);
  const args: EvalArgs = { posts: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--posts') args.posts = true;
    else if (arg === '--generator') {
      const model = argv[++i];
      if (model === undefined || model.startsWith('--'))
        throw new Error('--generator needs a model');
      args.generator = model;
    } else if (arg === '--case') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--'))
        throw new Error('--case needs a case index');
      if (!/^\d+$/.test(value))
        throw new Error(`--case needs a whole number, got ${value}`);
      const index = Number(value);
      const cases = (args.cases ??= []);
      if (!cases.includes(index)) cases.push(index);
    } else throw new Error(`unknown argument: ${arg}`);
  }
  if (args.cases && !args.posts)
    throw new Error('--case only works with --posts');
  return args;
}

/** Refuses a `--case` index outside the post golden set of `total` cases. */
export function checkCaseIndices(
  cases: readonly number[],
  total: number,
): void {
  for (const index of cases)
    if (index >= total)
      throw new Error(
        `--case ${index} is out of range: the post golden set has ${total} cases (0-${total - 1})`,
      );
}
