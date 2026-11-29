import { randomUUID } from 'node:crypto';
import { gmailConnectionsContract } from './gmail-connections.contract.testing';
import { MemoryGmailConnectionsRepository } from './testing/memory-gmail-connections.repository';

describe('memory gmail connections repository', () => {
  let repo: MemoryGmailConnectionsRepository;
  beforeEach(() => {
    repo = new MemoryGmailConnectionsRepository();
  });
  gmailConnectionsContract(
    () => repo,
    async () => randomUUID(),
  );
});
