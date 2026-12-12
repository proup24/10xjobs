import { goldenOpeningFromV4, stripCompanyPage } from './import';

describe('stripCompanyPage', () => {
  it('drops the company page up to the LinkedIn posting heading, its own headings too', () => {
    const description = [
      '## Company page (Ashby)',
      'About Acme.',
      '## What you will do',
      'Company-page duties.',
      '## LinkedIn posting',
      'Senior Backend Engineer, remote.',
      '## Requirements',
      'Node.js.',
    ].join('\n');
    expect(stripCompanyPage(description)).toBe(
      'Senior Backend Engineer, remote.\n## Requirements\nNode.js.',
    );
  });

  it('leaves a description without a company page alone', () => {
    const description = 'Intro.\n## Requirements\nNode.js.';
    expect(stripCompanyPage(description)).toBe(description);
  });
});

describe('goldenOpeningFromV4', () => {
  it('reads worldwide as an anywhere scope and a mentioned office as company', () => {
    expect(
      goldenOpeningFromV4(
        ['remote'],
        [{ kind: 'worldwide' }, { kind: 'region', code: 'EMEA' }],
        'mention',
      ),
    ).toEqual({
      opening: {
        arrangements: ['remote'],
        places: [],
        scope: { kind: 'anywhere', places: [] },
      },
      company: [{ kind: 'region', code: 'EMEA' }],
    });
  });

  it('reads a remote label as a stated scope', () => {
    expect(
      goldenOpeningFromV4(
        ['remote'],
        [{ kind: 'city', name: 'Lisbon', countryCode: 'PT' }],
        'label',
      ).opening.scope,
    ).toEqual({
      kind: 'stated',
      places: [{ kind: 'city', name: 'Lisbon', countryCode: 'PT' }],
    });
  });
});
