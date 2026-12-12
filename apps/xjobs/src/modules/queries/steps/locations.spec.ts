import { hasLocation } from './locations';

describe('hasLocation', () => {
  it('is false when every list is empty', () => {
    expect(hasLocation({ remote: [], hybrid: [], onsite: [] })).toBe(false);
  });

  it('is true when only onsite has a location', () => {
    expect(
      hasLocation({ remote: [], hybrid: [], onsite: ['Casablanca, Morocco'] }),
    ).toBe(true);
  });
});
