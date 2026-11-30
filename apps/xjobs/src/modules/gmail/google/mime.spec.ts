import { buildMime } from './mime';

const base = {
  from: 'me@gmail.com',
  to: 'hr@example.com',
  subject: 'Application to Developer',
  body: 'Hello',
  attachment: { filename: 'cv.pdf', content: Buffer.from('%PDF-1.4 data') },
};

function parts(raw: string) {
  const boundary = /boundary="([^"]+)"/.exec(raw)?.[1] ?? '';
  const [head, ...rest] = raw.split(`--${boundary}`);
  return { boundary, head: head ?? '', parts: rest.slice(0, -1) };
}

describe('buildMime', () => {
  it('builds a CRLF multipart/mixed message with the headers', () => {
    const raw = buildMime(base);
    expect(raw).not.toMatch(/[^\r]\n/);
    expect(raw).toContain('From: me@gmail.com\r\n');
    expect(raw).toContain('To: hr@example.com\r\n');
    expect(raw).toContain('Subject: Application to Developer\r\n');
    expect(raw).toContain('MIME-Version: 1.0\r\n');
    expect(raw).toMatch(/Content-Type: multipart\/mixed; boundary="[^"]+"\r\n/);
  });

  it('encodes a non-ASCII subject as RFC 2047', () => {
    const raw = buildMime({ ...base, subject: 'Application to Développeur' });
    const line = /Subject: (.*)\r\n/.exec(raw)?.[1] ?? '';
    expect(line).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
    const b64 = line.slice('=?UTF-8?B?'.length, -2);
    expect(Buffer.from(b64, 'base64').toString('utf8')).toBe(
      'Application to Développeur',
    );
  });

  it('splits a long non-ASCII subject into words of at most 75 characters', () => {
    const subject = 'é'.repeat(120);
    const raw = buildMime({ ...base, subject });
    const header = /Subject: ((?:.|\r\n )*)\r\nMIME/.exec(raw)?.[1] ?? '';
    const words = header.split('\r\n ');
    expect(words.length).toBeGreaterThan(1);
    for (const w of words) expect(w.length).toBeLessThanOrEqual(75);
    const decoded = words
      .map((w) => Buffer.from(w.slice(10, -2), 'base64').toString('utf8'))
      .join('');
    expect(decoded).toBe(subject);
  });

  it('carries the body as base64 UTF-8 that round-trips', () => {
    const body = 'Bonjour, je suis très intéressé. ' + 'é'.repeat(200);
    const { parts: p } = parts(buildMime({ ...base, body }));
    const text = p[0] ?? '';
    expect(text).toContain('Content-Type: text/plain; charset=UTF-8');
    expect(text).toContain('Content-Transfer-Encoding: base64');
    const encoded = text.split('\r\n\r\n')[1] ?? '';
    for (const l of encoded.trim().split('\r\n'))
      expect(l.length).toBeLessThanOrEqual(76);
    expect(
      Buffer.from(encoded.replace(/\r\n/g, ''), 'base64').toString('utf8'),
    ).toBe(body);
  });

  it('attaches the PDF wrapped at 76 with an encoded filename', () => {
    const content = Buffer.alloc(500, 7);
    const raw = buildMime({
      ...base,
      attachment: { filename: 'CV Jean-Pierre.pdf', content },
    });
    const pdf = parts(raw).parts[1] ?? '';
    expect(pdf).toContain('Content-Type: application/pdf');
    expect(pdf).toContain("filename*=UTF-8''CV%20Jean-Pierre.pdf");
    const encoded = (pdf.split('\r\n\r\n')[1] ?? '').trim();
    const lines = encoded.split('\r\n');
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(76);
    expect(Buffer.from(lines.join(''), 'base64').equals(content)).toBe(true);
  });

  it.each([
    ['CV Jean-Pierre.pdf', 'CV Jean-Pierre.pdf'],
    ['CV Désirée.pdf', 'CV D_sir_e.pdf'],
    ['a"b\\c.pdf', 'a_b_c.pdf'],
  ])('gives %s an ASCII filename and name fallback', (filename, ascii) => {
    const raw = buildMime({
      ...base,
      attachment: { filename, content: Buffer.from('x') },
    });
    const pdf = parts(raw).parts[1] ?? '';
    expect(pdf).toContain(`Content-Type: application/pdf; name="${ascii}"`);
    expect(pdf).toMatch(
      new RegExp(
        `Content-Disposition: attachment; filename="${ascii.replace(/[.]/g, '\\.')}"; filename\\*=UTF-8''`,
      ),
    );
  });

  it('throws unless from and to are single bare addresses', () => {
    for (const bad of [
      'a@x.co, b@x.co',
      'Ann <a@x.co>',
      '"Ann" a@x.co',
      'a@x.co;b@x.co',
      'a b@x.co',
      'a@@x.co',
      'nobody',
    ]) {
      expect(() => buildMime({ ...base, to: bad })).toThrow();
      expect(() => buildMime({ ...base, from: bad })).toThrow();
    }
  });

  it('percent-encodes non-ASCII and reserved filename characters', () => {
    const raw = buildMime({
      ...base,
      attachment: { filename: "Rémi (1)'*.pdf", content: Buffer.from('x') },
    });
    expect(raw).toContain("filename*=UTF-8''R%C3%A9mi%20%281%29%27%2A.pdf");
  });

  it('ends with the closing boundary', () => {
    const raw = buildMime(base);
    const { boundary } = parts(raw);
    expect(raw.endsWith(`--${boundary}--\r\n`)).toBe(true);
  });

  it.each(['from', 'to', 'subject'] as const)(
    'throws on a line break in %s',
    (field) => {
      expect(() => buildMime({ ...base, [field]: 'a\nBcc: x@y.z' })).toThrow();
      expect(() => buildMime({ ...base, [field]: 'a\rb' })).toThrow();
    },
  );

  it('throws on a line break in the filename', () => {
    expect(() =>
      buildMime({
        ...base,
        attachment: { filename: 'a\r\nb.pdf', content: Buffer.from('x') },
      }),
    ).toThrow();
  });
});
