import { journalDatabaseFrom } from './settings.ts';
import { verifyJournal } from './verifier.ts';

// Verifies the journal, and prints what it found in JSON (docs/hosting.md):
// that the journal is intact, or the first entry that is not as the journal
// chain recorded it. Run in the portal's container, whose settings it reads:
//   node /repo/journal/src/verify.ts
// It exits with 0 when the journal is intact, 1 when an entry is not, and 2
// when it could not tell.

try {
  const verification = await verifyJournal(journalDatabaseFrom(process.env));
  process.stdout.write(`${JSON.stringify(verification, null, 2)}\n`);
  process.exitCode = verification.fault === null ? 0 : 1;
} catch (error) {
  process.stderr.write(`The journal could not be verified: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
