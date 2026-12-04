import { Resolver } from 'node:dns/promises';
import { domainToASCII } from 'node:url';

export type MailServerAnswer = 'yes' | 'no' | 'unknown';
export type MxResolver = (
  domain: string,
) => Promise<{ exchange: string; priority: number }[]>;

export const MAIL_SERVER_TIMEOUT_MS = 5000;

const NO_MAIL_SERVER_CODES = new Set(['ENOTFOUND', 'ENODATA']);

function defaultResolveMx(): MxResolver {
  const resolver = new Resolver({ timeout: MAIL_SERVER_TIMEOUT_MS, tries: 1 });
  return (domain) => resolver.resolveMx(domain);
}

function domainOf(address: string): string {
  const domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase();
  return domainToASCII(domain.replace(/\.+$/, ''));
}

/** Whether the address's domain has a mail server: one MX lookup, never throws. */
export async function mailServerOf(
  address: string,
  opts: { resolveMx?: MxResolver; timeoutMs?: number } = {},
): Promise<MailServerAnswer> {
  let timer: NodeJS.Timeout | undefined;
  try {
    if (!address.includes('@')) return 'unknown';
    const domain = domainOf(address);
    if (domain === '') return 'unknown';
    const resolveMx = opts.resolveMx ?? defaultResolveMx();
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(
        () => resolve('timeout'),
        opts.timeoutMs ?? MAIL_SERVER_TIMEOUT_MS,
      );
    });
    const records = await Promise.race([resolveMx(domain), timeout]);
    if (records === 'timeout') return 'unknown';
    return records.some((r) => r.exchange !== '' && r.exchange !== '.')
      ? 'yes'
      : 'no';
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return typeof code === 'string' && NO_MAIL_SERVER_CODES.has(code)
      ? 'no'
      : 'unknown';
  } finally {
    clearTimeout(timer);
  }
}
