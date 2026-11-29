export const ADDRESS_CASES: Array<{ input: string; expected: string | null }> =
  [
    { input: '  Jobs+LinkedIn@Acme.COM ', expected: 'jobs@acme.com' },
    { input: 'a+b+c@x.io', expected: 'a@x.io' },
    { input: 'jobs@acme.com', expected: 'jobs@acme.com' },
    { input: '', expected: null },
    { input: 'no-at-sign', expected: null },
    { input: 'two@@x.io', expected: null },
    { input: '@x.io', expected: null },
    { input: 'a@', expected: null },
    { input: 'a@x', expected: null },
    { input: 'a b@x.io', expected: null },
    { input: '+tag@x.io', expected: null },
    // Parity with SQL: JS trim and \s strip U+FEFF (BOM) but not U+0085 (NEL).
    { input: '\uFEFFjobs@acme.com\uFEFF', expected: 'jobs@acme.com' },
    { input: 'jo\uFEFFbs@acme.com', expected: null },
    { input: '\u0085jobs@acme.com', expected: '\u0085jobs@acme.com' },
    { input: '\u2005jobs@acme.com\u3000', expected: 'jobs@acme.com' },
  ];
