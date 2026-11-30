import { describe, expect, it } from 'vitest';
import { POST_SCHEMA_VERSION } from '../schema/post-extraction';
import {
  emailGateEvalLine,
  emailGateFields,
  emailGateKey,
  emailSendingOn,
} from './email-gate';
import { postKeyPromptHash } from './post-store.service';

describe('email gate', () => {
  it('key is 16 hex characters, stable, and changes with the model', () => {
    const key = emailGateKey('model-a');
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(emailGateKey('model-a')).toBe(key);
    expect(emailGateKey('model-b')).not.toBe(key);
  });

  it('fields carry the post key prompt hash, schema version and model', () => {
    expect(emailGateFields('m')).toEqual({
      promptHash: postKeyPromptHash(),
      schemaVersion: POST_SCHEMA_VERSION,
      model: 'm',
    });
    expect(emailGateFields('m').promptHash).toBe(postKeyPromptHash());
  });

  it('emailSendingOn is true only for the exact key', () => {
    expect(emailSendingOn(undefined, 'm')).toBe(false);
    expect(emailSendingOn('', 'm')).toBe(false);
    expect(emailSendingOn('wrong', 'm')).toBe(false);
    expect(emailSendingOn(emailGateKey('other'), 'm')).toBe(false);
    expect(emailSendingOn(emailGateKey('m'), 'm')).toBe(true);
  });

  it('eval line: key with model on pass, fixed text on fail, note on a subset', () => {
    expect(emailGateEvalLine({ pass: true, subset: false }, 'm')).toBe(
      `EMAIL_SENDING_KEY=${emailGateKey('m')} (model m)`,
    );
    expect(emailGateEvalLine({ pass: false, subset: false }, 'm')).toBe(
      'EMAIL_SENDING_KEY not printed: bars failed',
    );
    expect(emailGateEvalLine({ pass: true, subset: true }, 'm')).toBe(
      'EMAIL_SENDING_KEY not printed: subset run, bars not computed',
    );
  });
});
