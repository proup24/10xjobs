import { createHash } from 'node:crypto';
import { POST_SCHEMA_VERSION } from '../schema/post-extraction';
import { postKeyPromptHash } from './post-store.service';

/** What the email kill switch is derived from; any change turns sending off. */
export function emailGateFields(extractionModel: string): {
  promptHash: string;
  schemaVersion: number;
  model: string;
} {
  return {
    promptHash: postKeyPromptHash(),
    schemaVersion: POST_SCHEMA_VERSION,
    model: extractionModel,
  };
}

/** The `EMAIL_SENDING_KEY` value a passing post eval prints for this model. */
export function emailGateKey(extractionModel: string): string {
  const f = emailGateFields(extractionModel);
  return createHash('sha256')
    .update(`${f.promptHash}|${f.schemaVersion}|${f.model}`)
    .digest('hex')
    .slice(0, 16);
}

/** Sending is on only when the env key is non-empty and equals the current key. */
export function emailSendingOn(
  envKey: string | undefined,
  extractionModel: string,
): boolean {
  return (
    typeof envKey === 'string' &&
    envKey !== '' &&
    envKey === emailGateKey(extractionModel)
  );
}

/** The line the post eval prints about the key. */
export function emailGateEvalLine(
  run: { pass: boolean; subset: boolean },
  model: string,
): string {
  if (run.subset)
    return 'EMAIL_SENDING_KEY not printed: subset run, bars not computed';
  return run.pass
    ? `EMAIL_SENDING_KEY=${emailGateKey(model)} (model ${model})`
    : 'EMAIL_SENDING_KEY not printed: bars failed';
}
