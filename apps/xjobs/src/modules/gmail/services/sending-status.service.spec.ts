import { MemoryGmailConnectionsRepository } from '../repositories/testing/memory-gmail-connections.repository';
import { MemorySendingStatusRepository } from '../repositories/testing/memory-sending-status.repository';
import { GmailConnectionService } from './gmail-connection.service';
import { SendingStatusService } from './sending-status.service';

const USER = '00000000-0000-7000-8000-0000000000a1';

describe('SendingStatusService', () => {
  let reads: MemorySendingStatusRepository;
  let service: SendingStatusService;
  let sendingOn = false;
  beforeEach(() => {
    sendingOn = false;
    reads = new MemorySendingStatusRepository();
    // Gmail not configured: status() must still work.
    const gmail = new GmailConnectionService(
      new MemoryGmailConnectionsRepository(),
      null,
      undefined as never,
    );
    service = new SendingStatusService(gmail, reads, () => sendingOn);
  });

  it('reports a user with no rows', async () => {
    expect(await service.status(USER)).toEqual({
      gmail: {
        status: 'none',
        address: null,
        connectedAt: null,
        expiresAt: null,
      },
      paused: false,
      pausedReason: null,
      missing: ['name', 'linkedin'],
      sendingOn: false,
      everOn: false,
      burst: null,
      noResume: [],
    });
  });

  it('reports whether sending was ever switched on', async () => {
    reads.byUser.set(USER, { everOn: true });
    expect((await service.status(USER)).everOn).toBe(true);
  });

  it('reports the kill switch', async () => {
    sendingOn = true;
    expect((await service.status(USER)).sendingOn).toBe(true);
  });

  it('gives the burst numbers only for a burst pause, the usual day rounded up', async () => {
    reads.byUser.set(USER, {
      paused: true,
      pausedReason: 'burst',
      sends: { last24h: 12, prior7d: 8 },
    });
    expect((await service.status(USER)).burst).toEqual({
      last24h: 12,
      usualDaily: 2,
    });
    reads.byUser.set(USER, {
      paused: true,
      pausedReason: 'user',
      sends: { last24h: 12, prior7d: 8 },
    });
    expect((await service.status(USER)).burst).toBeNull();
    reads.byUser.set(USER, {
      paused: false,
      pausedReason: 'burst',
      sends: { last24h: 12, prior7d: 0 },
    });
    expect((await service.status(USER)).burst).toBeNull();
  });

  it('gives a zero usual day when there were no earlier sends', async () => {
    reads.byUser.set(USER, {
      paused: true,
      pausedReason: 'burst',
      sends: { last24h: 11, prior7d: 0 },
    });
    expect((await service.status(USER)).burst).toEqual({
      last24h: 11,
      usualDaily: 0,
    });
  });

  it('lists the profiles held for a missing resume', async () => {
    reads.byUser.set(USER, {
      noResume: [{ profileId: 'p1', label: 'Backend engineer' }],
    });
    expect((await service.status(USER)).noResume).toEqual([
      { profileId: 'p1', label: 'Backend engineer' },
    ]);
  });

  it('does not ask for linkedin when no template uses it', async () => {
    reads.byUser.set(USER, {
      name: 'Sam',
      templates: [{ subject: 'Hi {role}', body: 'Regards, {name}' }],
    });
    expect((await service.status(USER)).missing).toEqual([]);
  });

  it('asks for linkedin when any of several templates uses it', async () => {
    reads.byUser.set(USER, {
      name: 'Sam',
      templates: [
        { subject: 'Hi {role}', body: 'Regards, {name}' },
        { subject: 'Hi {role}', body: 'Find me: {linkedin}' },
      ],
    });
    expect((await service.status(USER)).missing).toEqual(['linkedin']);
  });

  it('placeholders inside [[ ]] are not required', async () => {
    reads.byUser.set(USER, {
      name: '',
      templates: [{ subject: 'Hi {role}', body: 'Hello[[ {name}]]' }],
    });
    expect((await service.status(USER)).missing).toEqual([]);
  });

  it('treats a whitespace-only name as missing', async () => {
    reads.byUser.set(USER, { name: '  \n ', hasLinkedin: true });
    expect((await service.status(USER)).missing).toEqual(['name']);
  });

  it('blank as in SQL: a no-break space or BOM name is missing, a zero-width space is not', async () => {
    reads.byUser.set(USER, { name: '\u00a0\ufeff', hasLinkedin: true });
    expect((await service.status(USER)).missing).toEqual(['name']);
    reads.byUser.set(USER, { name: '\u200b', hasLinkedin: true });
    expect((await service.status(USER)).missing).toEqual([]);
  });

  it('reports nothing missing when everything is set', async () => {
    reads.byUser.set(USER, { name: 'Sam', hasLinkedin: true });
    expect((await service.status(USER)).missing).toEqual([]);
  });

  it('reports a burst pause', async () => {
    reads.byUser.set(USER, { paused: true, pausedReason: 'burst' });
    expect(await service.status(USER)).toMatchObject({
      paused: true,
      pausedReason: 'burst',
    });
  });

  it('reports a user pause', async () => {
    reads.byUser.set(USER, { paused: true, pausedReason: 'user' });
    expect(await service.status(USER)).toMatchObject({
      paused: true,
      pausedReason: 'user',
    });
  });
});
