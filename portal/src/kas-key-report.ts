import { journalDatabaseFrom } from '@dcs/journal';
import { documentsDirectoryFrom } from './config.ts';
import { sealedCopyExports } from './journal.ts';
import { protectedByKasKey } from './protected-by-kas-key.ts';

// Lists what a KAS key protects, in JSON, for the report of its compromise
// (SECURITY.md): the stored documents whose portions it seals, the sealed
// copies exported under it or holding such portions, the exports recorded
// before the journal named keys, and what it could not read. Run in the
// portal's container, whose settings it reads:
//   node src/kas-key-report.ts <KAS key id>

const [kasKeyId] = process.argv.slice(2);
if (kasKeyId === undefined || kasKeyId === '') {
  process.stderr.write('Usage: node src/kas-key-report.ts <KAS key id>\n');
  process.exitCode = 2;
} else {
  const journalDatabase = journalDatabaseFrom(process.env);
  const report = await protectedByKasKey(kasKeyId, documentsDirectoryFrom(process.env), {
    sealedCopyExports: () => sealedCopyExports(journalDatabase),
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
