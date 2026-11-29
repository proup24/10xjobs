import { MemoryGmailConnectionsRepository } from '../repositories/testing/memory-gmail-connections.repository';
import { MemorySendingStatusRepository } from '../repositories/testing/memory-sending-status.repository';
import { GmailConnectionService } from './gmail-connection.service';
import { SendingStatusService } from './sending-status.service';

const USER = '00000000-0000-7000-8000-0000000000a1';

describe('SendingStatusService', () => {
  let reads: MemorySendingStatusRepository;
  let service: SendingStatusService;
  beforeEach(() => {
    reads = new MemorySendingStatusRepository();
    // Gmail not configured: status() must still work.
    const gmail = new GmailConnectionService(
      new MemoryGmailConnectionsRepository(),
      null,
      undefined as never,
    );
    service = new SendingStatusService(gmail, reads);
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
    });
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

  it('treats a whitespace-only name as missing', async () => {
    reads.byUser.set(USER, { name: '  \n ', hasLinkedin: true });
    expect((await service.status(USER)).missing).toEqual(['name']);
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
