import { describe, expect, it } from 'vitest';
import { gmailNotice, gmailRefusal, orderProfiles } from './sending';

describe('orderProfiles', () => {
  it('puts the stored order first, then the rest oldest first', () => {
    expect(orderProfiles(['a', 'b', 'c', 'd'], ['c', 'a'])).toEqual([
      'c',
      'a',
      'b',
      'd',
    ]);
  });

  it('drops stored ids that are gone, and repeats', () => {
    expect(orderProfiles(['a', 'b'], ['x', 'b', 'b'])).toEqual(['b', 'a']);
  });

  it('with no stored order keeps the given (oldest first) order', () => {
    expect(orderProfiles(['a', 'b'], [])).toEqual(['a', 'b']);
  });
});

describe('gmailRefusal', () => {
  it('keeps a known refusal and maps anything else to google_refused', () => {
    expect(gmailRefusal('send_not_granted')).toBe('send_not_granted');
    expect(gmailRefusal('something new')).toBe('google_refused');
  });
});

describe('gmailNotice', () => {
  it('has no notice for an unknown value', () => {
    expect(gmailNotice('javascript:alert(1)')).toBeNull();
    expect(gmailNotice(undefined)).toBeNull();
  });
});
