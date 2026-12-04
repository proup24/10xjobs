import type { MailServerAnswer } from '@xjobs/email/mail-server';

/** Injection token for the recipient domain's mail server check. */
export const MAIL_SERVER_CHECK = Symbol('MAIL_SERVER_CHECK');

/** Whether the address's domain takes mail: `no` only on a firm answer; `unknown` sends. */
export type MailServerCheck = (address: string) => Promise<MailServerAnswer>;
