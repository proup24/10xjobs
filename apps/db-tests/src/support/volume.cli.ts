/** Entry point of `pnpm --filter @xjobs/db-tests db:volume`; see volume.ts. */
import {
  cleanupVolume,
  HELD_TIMING_VOLUME,
  seedVolume,
  VOLUME_EMAIL,
  volumeUser,
} from './volume.js';

async function main(argv: string[]): Promise<void> {
  if (argv.includes('--cleanup')) {
    await cleanupVolume();
    console.log('Removed every volume row.');
    return;
  }
  const at = argv.indexOf('--email');
  const email = at >= 0 ? argv[at + 1] : VOLUME_EMAIL;
  const userId = await volumeUser(email);
  const started = Date.now();
  const profileId = await seedVolume(
    userId,
    argv.includes('--held') ? HELD_TIMING_VOLUME : undefined,
  );
  console.log(
    `Seeded ${email} (user ${userId}, profile ${profileId}) in ${Date.now() - started} ms.`,
  );
}

main(process.argv.slice(2)).catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
