/** Argument parsing for `db:embed-backfill` and `db:gate-report`, kept apart so specs can import it. */
import { EMBED_CONFIG } from 'src/modules/embeddings/config/embeddings.config';
import {
  EMBEDDING_MODELS,
  type ModelName,
} from 'src/modules/embeddings/models/models';

export interface GateArgs {
  /** The window, at most the 30 days retention keeps whole. */
  days: number;
  model: ModelName;
  margin: number;
  dryRun: boolean;
}

const isModel = (name: string): name is ModelName =>
  Object.hasOwn(EMBEDDING_MODELS, name);

/** `--days` and `--model` always; `--margin` and `--dry-run` only where `flags` names them. */
export function parseGateArgs(
  rawArgv: readonly string[],
  defaultModel: ModelName,
  flags: readonly ('--margin' | '--dry-run')[],
): GateArgs {
  const argv = rawArgv[0] === '--' ? rawArgv.slice(1) : rawArgv;
  const args: GateArgs = {
    days: EMBED_CONFIG.windowDays,
    model: defaultModel,
    margin: EMBED_CONFIG.margin,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = argv[i + 1] ?? '';
    if (arg === '--days') {
      const days = Number(value);
      if (!Number.isInteger(days) || days < 1 || days > EMBED_CONFIG.windowDays)
        throw new Error(
          `--days needs a whole number from 1 to ${EMBED_CONFIG.windowDays}`,
        );
      args.days = days;
      i += 1;
    } else if (arg === '--model') {
      if (!isModel(value))
        throw new Error(
          `--model needs one of ${Object.keys(EMBEDDING_MODELS).join(', ')}`,
        );
      args.model = value;
      i += 1;
    } else if (arg === '--margin' && flags.includes(arg)) {
      const margin = value === '' ? NaN : Number(value);
      if (!Number.isFinite(margin) || margin < 0)
        throw new Error('--margin needs a number of at least 0');
      args.margin = margin;
      i += 1;
    } else if (arg === '--dry-run' && flags.includes(arg)) args.dryRun = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return args;
}

/** The worker's model (`EMBED_MODEL`), else the default. */
export function envModel(
  env: NodeJS.ProcessEnv,
  fallback: ModelName,
): ModelName {
  const name = env.EMBED_MODEL;
  if (name === undefined || name === '') return fallback;
  if (!isModel(name))
    throw new Error(`EMBED_MODEL is not a known model: ${name}`);
  return name;
}
