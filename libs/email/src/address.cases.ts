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
  ];
