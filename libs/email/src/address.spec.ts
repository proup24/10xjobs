import { ADDRESS_CASES } from './address.cases.js';
import { normalizeAddress } from './address.js';

describe('normalizeAddress', () => {
  it.each(ADDRESS_CASES)('$input -> $expected', ({ input, expected }) => {
    expect(normalizeAddress(input)).toBe(expected);
  });
});
