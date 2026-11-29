import { randomBytes } from 'node:crypto';
import { openState, sealState, STATE_TTL_MS } from './oauth-state';

const key = randomBytes(32);
const now = new Date('2026-11-29T10:00:00Z');
const state = {
  userId: 'u-1',
  verifier: 'v-1',
  exp: now.getTime() + STATE_TTL_MS,
};

describe('oauth state', () => {
  it('round trips userId and verifier', () => {
    expect(openState(sealState(state, key), key, now)).toEqual({
      userId: 'u-1',
      verifier: 'v-1',
    });
  });

  it('lives ten minutes', () => {
    expect(STATE_TTL_MS).toBe(600_000);
  });

  it('is url-safe and differs per seal', () => {
    const a = sealState(state, key);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(a).not.toBe(sealState(state, key));
  });

  it('gives null when a byte is flipped', () => {
    const raw = Buffer.from(sealState(state, key), 'base64url');
    for (const i of [0, 12, raw.length - 1]) {
      const copy = Buffer.from(raw);
      copy[i] ^= 1;
      expect(openState(copy.toString('base64url'), key, now)).toBeNull();
    }
  });

  it('gives null once expired', () => {
    const sealed = sealState(state, key);
    expect(openState(sealed, key, new Date(state.exp + 1))).toBeNull();
  });

  it('gives null with the wrong key or malformed input', () => {
    const sealed = sealState(state, key);
    expect(openState(sealed, randomBytes(32), now)).toBeNull();
    expect(openState('not-a-state', key, now)).toBeNull();
    expect(openState('', key, now)).toBeNull();
  });
});
