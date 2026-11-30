export interface MimeMessage {
  from: string;
  to: string;
  subject: string;
  body: string;
  attachment: { filename: string; content: Buffer };
}

const CRLF = '\r\n';

/** One bare address: a single `@`, no whitespace, comma, angle bracket, quote or semicolon. */
function address(name: string, value: string): string {
  header(name, value);
  if (!/^[^\s@,<>";]+@[^\s@,<>";]+$/.test(value))
    throw new Error(`MIME header ${name} is not a single bare address`);
  return value;
}

/** ASCII fallback for clients that ignore RFC 2231: `"`, `\` and non-ASCII become `_`. */
function asciiName(name: string): string {
  return name.replace(/[^\x20-\x7e]|["\\]/g, '_');
}

function header(name: string, value: string): string {
  if (/[\r\n]/.test(value))
    throw new Error(`MIME header ${name} contains a line break`);
  return value;
}

/** Base64 wrapped at 76 characters, CRLF between lines. */
function wrap64(content: Buffer): string {
  const b64 = content.toString('base64');
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) lines.push(b64.slice(i, i + 76));
  return lines.join(CRLF);
}

/** RFC 2047 encoded words of at most 45 bytes each, split on code points. */
function encodeSubject(subject: string): string {
  if (/^[\x20-\x7e]*$/.test(subject)) return subject;
  const words: string[] = [];
  let chunk: Buffer[] = [];
  let size = 0;
  const flush = () => {
    if (chunk.length)
      words.push(`=?UTF-8?B?${Buffer.concat(chunk).toString('base64')}?=`);
    chunk = [];
    size = 0;
  };
  for (const ch of subject) {
    const bytes = Buffer.from(ch, 'utf8');
    if (size + bytes.length > 45) flush();
    chunk.push(bytes);
    size += bytes.length;
  }
  flush();
  return words.join(`${CRLF} `);
}

/** RFC 5987 percent-encoding of a UTF-8 filename. */
function encodeFilename(name: string): string {
  return encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * A plain-text email with one PDF attached, as an RFC 5322 message with CRLF line endings.
 * No Date or Message-ID: Gmail sets both. Throws when a header value holds CR or LF.
 */
export function buildMime(m: MimeMessage): string {
  const from = address('From', m.from);
  const to = address('To', m.to);
  const subject = header('Subject', m.subject);
  const filename = header('filename', m.attachment.filename);
  // A UUID in hex: no `=_` or `--` can occur inside base64 content, so it never collides.
  const boundary = `=_xjobs_${crypto.randomUUID().replaceAll('-', '')}`;
  const lines = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${encodeSubject(subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap64(Buffer.from(m.body, 'utf8')),
    `--${boundary}`,
    `Content-Type: application/pdf; name="${asciiName(filename)}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${asciiName(filename)}"; filename*=UTF-8''${encodeFilename(filename)}`,
    '',
    wrap64(m.attachment.content),
    `--${boundary}--`,
    '',
  ];
  return lines.join(CRLF);
}
