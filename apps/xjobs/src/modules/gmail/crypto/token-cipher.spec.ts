import { randomBytes } from 'node:crypto';
import { decryptToken, encryptToken } from './token-cipher';

const key = randomBytes(32);

describe('token cipher', () => {
  it('round trips', () => {
    expect(decryptToken(encryptToken('refresh-token', key), key)).toBe(
      'refresh-token',
    );
  });

  it('gives different output for the same text', () => {
    expect(encryptToken('same', key)).not.toBe(encryptToken('same', key));
  });

  it('throws when any byte is flipped', () => {
    const raw = Buffer.from(encryptToken('secret-value', key), 'base64');
    for (const i of [0, 12, 20, raw.length - 1]) {
      const copy = Buffer.from(raw);
      copy[i] ^= 1;
      expect(() => decryptToken(copy.toString('base64'), key)).toThrow();
    }
  });

  it('throws with the wrong key and does not echo the input', () => {
    const sealed = encryptToken('secret-value', key);
    let message = '';
    try {
      decryptToken(sealed, randomBytes(32));
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toBe('');
    expect(message).not.toContain(sealed);
    expect(message).not.toContain('secret-value');
  });

  it('throws on a too-short input', () => {
    expect(() => decryptToken('AAAA', key)).toThrow();
  });
});
