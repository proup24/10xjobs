import { Logger } from '@nestjs/common';
import { emailGateFields, emailGateKey } from 'src/modules/processor';
import { MemoryEmailSendsRepository } from '../repositories/testing/memory-email-sends.repository';
import { EmailGateService } from './email-gate.service';

const MODEL = 'claude-sonnet-5-5';
const USER = '00000000-0000-7000-8000-0000000000a1';
const REVOKED = '00000000-0000-7000-8000-0000000000a2';
const EXPIRED = '00000000-0000-7000-8000-0000000000a3';
const T0 = new Date('2026-11-30T10:00:00.000Z');

function setup(sendingKey: string | undefined) {
  let now = T0;
  const repo = new MemoryEmailSendsRepository(() => now);
  repo.connections.set(USER, {
    status: 'connected',
    expiresAt: null,
    sendingSince: null,
  });
  repo.connections.set(REVOKED, {
    status: 'revoked',
    expiresAt: null,
    sendingSince: null,
  });
  repo.connections.set(EXPIRED, {
    status: 'connected',
    expiresAt: new Date(T0.getTime() - 1),
    sendingSince: null,
  });
  const gate = new EmailGateService(repo, {
    sendingKey,
    extractionModel: MODEL,
  });
  return {
    repo,
    gate,
    tick: (ms: number) => (now = new Date(now.getTime() + ms)),
  };
}

describe('EmailGateService', () => {
  it('is on only when the env key equals the current gate key', () => {
    expect(setup(emailGateKey(MODEL)).gate.on()).toBe(true);
    expect(setup(undefined).gate.on()).toBe(false);
    expect(setup('').gate.on()).toBe(false);
    expect(setup('0123456789abcdef').gate.on()).toBe(false);
    expect(setup(emailGateKey('other-model')).gate.on()).toBe(false);
  });

  it('sync on: writes the gate fields, firstOnAt once and sendingSince only once', async () => {
    const { repo, gate, tick } = setup(emailGateKey(MODEL));
    await gate.sync();
    const f = emailGateFields(MODEL);
    expect(repo.runtime).toEqual({
      sendingOn: true,
      gatePromptHash: f.promptHash,
      gateSchemaVersion: f.schemaVersion,
      gateModel: f.model,
      firstOnAt: T0,
    });
    expect(repo.connections.get(USER)?.sendingSince).toEqual(T0);
    // Revoked or expired connections are not switched on.
    expect(repo.connections.get(REVOKED)?.sendingSince).toBeNull();
    expect(repo.connections.get(EXPIRED)?.sendingSince).toBeNull();
    tick(60_000);
    await gate.sync();
    expect(repo.runtime.firstOnAt).toEqual(T0);
    expect(repo.connections.get(USER)?.sendingSince).toEqual(T0);
  });

  it('sync off: sendingOn false, gate fields and firstOnAt kept, sendingSince untouched', async () => {
    const on = setup(emailGateKey(MODEL));
    await on.gate.sync();
    const off = new EmailGateService(on.repo, {
      sendingKey: undefined,
      extractionModel: MODEL,
    });
    const before = { ...on.repo.runtime };
    on.repo.connections.set(REVOKED, {
      status: 'connected',
      expiresAt: null,
      sendingSince: null,
    });
    await off.sync();
    expect(on.repo.runtime).toEqual({ ...before, sendingOn: false });
    expect(on.repo.connections.get(REVOKED)?.sendingSince).toBeNull();
  });

  it('sync off on a fresh runtime leaves firstOnAt null', async () => {
    const { repo, gate } = setup(undefined);
    await gate.sync();
    expect(repo.runtime.sendingOn).toBe(false);
    expect(repo.runtime.firstOnAt).toBeNull();
    expect(repo.connections.get(USER)?.sendingSince).toBeNull();
  });

  it('sync logs the state only when it changes, not every sweep', async () => {
    const log = vi
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    try {
      const { gate } = setup(emailGateKey(MODEL));
      await gate.sync();
      await gate.sync();
      await gate.sync();
      const lines = log.mock.calls.map((c) => String(c[0]));
      expect(lines.filter((l) => l.startsWith('Email sending'))).toEqual([
        'Email sending on',
      ]);
    } finally {
      log.mockRestore();
    }
  });
});
