import { afterEach, describe, expect, it, vi } from 'vitest';
import { mailServerOf, type MxResolver } from './mail-server.js';

const coded = (code: string) => Object.assign(new Error(code), { code });

function fake(result: ReturnType<MxResolver> | (() => ReturnType<MxResolver>)) {
  const domains: string[] = [];
  const resolveMx: MxResolver = (domain) => {
    domains.push(domain);
    return typeof result === 'function' ? result() : result;
  };
  return { resolveMx, domains };
}

describe('mailServerOf', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('answers yes for an MX with a host', async () => {
    const { resolveMx } = fake(
      Promise.resolve([{ exchange: 'mx.acme.com', priority: 10 }]),
    );
    expect(await mailServerOf('jobs@acme.com', { resolveMx })).toBe('yes');
  });

  it.each(['ENOTFOUND', 'ENODATA'])('answers no on %s', async (code) => {
    const { resolveMx } = fake(() => Promise.reject(coded(code)));
    expect(await mailServerOf('jobs@acme.com', { resolveMx })).toBe('no');
  });

  it.each([
    ['no records', []],
    ['null MX (empty)', [{ exchange: '', priority: 0 }]],
    ['null MX (dot)', [{ exchange: '.', priority: 0 }]],
  ])('answers no for %s', async (_name, records) => {
    const { resolveMx } = fake(Promise.resolve(records));
    expect(await mailServerOf('jobs@acme.com', { resolveMx })).toBe('no');
  });

  it.each([
    ['ESERVFAIL', coded('ESERVFAIL')],
    ['ETIMEOUT', coded('ETIMEOUT')],
    ['ECONNREFUSED', coded('ECONNREFUSED')],
    ['a plain error', new Error('boom')],
  ])('answers unknown on %s', async (_name, error) => {
    const { resolveMx } = fake(() => Promise.reject(error));
    expect(await mailServerOf('jobs@acme.com', { resolveMx })).toBe('unknown');
  });

  it.each(['no-at-sign', 'a@'])(
    'answers unknown for %s without a lookup',
    async (address) => {
      const { resolveMx, domains } = fake(Promise.resolve([]));
      expect(await mailServerOf(address, { resolveMx })).toBe('unknown');
      expect(domains).toEqual([]);
    },
  );

  it.each([
    ['Jobs@Acme.COM.', 'acme.com'],
    ['jobs@münchen.de', 'xn--mnchen-3ya.de'],
  ])('looks up %s as %s', async (address, domain) => {
    const { resolveMx, domains } = fake(
      Promise.resolve([{ exchange: 'mx.x.com', priority: 1 }]),
    );
    await mailServerOf(address, { resolveMx });
    expect(domains).toEqual([domain]);
  });

  it('answers unknown when the lookup never settles', async () => {
    vi.useFakeTimers();
    const { resolveMx } = fake(new Promise(() => undefined));
    const answer = mailServerOf('jobs@acme.com', {
      resolveMx,
      timeoutMs: 5000,
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(await answer).toBe('unknown');
  });
});
