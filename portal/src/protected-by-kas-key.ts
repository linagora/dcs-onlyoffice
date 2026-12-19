import { readFile } from 'node:fs/promises';
import { listDocuments } from './documents.ts';
import { KAS_KEY_FIELD, PORTION_KAS_KEYS_FIELD, type StoredJournalEntry } from './journal.ts';
import { kasKeysOf, type PortionEnvelope, portionEnvelopesIn } from './portion-envelopes.ts';

// What a KAS key protects, for the report of its compromise: the stored
// documents whose portions' envelopes are sealed for it, and the sealed copies
// exported under it, or holding portions sealed for it, as the journal
// records them.

export interface DocumentUnderKey {
  id: string;
  name: string;
  // The portions with an envelope sealed for the key, even in a part that a
  // later part of the same portion replaced: the file still holds it.
  portions: string[];
}

export interface ExportRecords {
  sealedCopyExports(): Promise<StoredJournalEntry[]>;
}

// A stored file, or one of its portions' envelopes, whose KAS keys the report
// cannot tell: the portion id is null for a file that cannot be read whole.
export interface Unreadable {
  documentId: string;
  portionId: string | null;
  reason: string;
}

export interface ProtectedByKasKey {
  kasKeyId: string;
  documents: DocumentUnderKey[];
  unreadable: Unreadable[];
  // The sealed copies whose export the journal records under the key, as the
  // copy's own or as that of a portion it holds: whoever opened such a copy
  // holds the portion's envelope.
  sealedCopies: StoredJournalEntry[];
  // The sealed copies exported before the journal named the keys of each:
  // those exported while the key was the active one are sealed for it.
  exportsNamingNoKey: StoredJournalEntry[];
}

export async function protectedByKasKey(kasKeyId: string, documentsDirectory: string, journal: ExportRecords): Promise<ProtectedByKasKey> {
  const documents: DocumentUnderKey[] = [];
  const unreadable: Unreadable[] = [];
  for (const document of await listDocuments(documentsDirectory)) {
    let envelopes: PortionEnvelope[];
    try {
      envelopes = await portionEnvelopesIn(await readFile(document.filePath));
    } catch (error: unknown) {
      unreadable.push({ documentId: document.id, portionId: null, reason: reasonOf(error) });
      continue;
    }
    const portions = new Set<string>();
    for (const { portionId, envelope } of envelopes) {
      try {
        if ((await kasKeysOf(envelope)).includes(kasKeyId)) {
          portions.add(portionId);
        }
      } catch (error: unknown) {
        unreadable.push({ documentId: document.id, portionId, reason: reasonOf(error) });
      }
    }
    if (portions.size > 0) {
      documents.push({ id: document.id, name: document.fileName, portions: [...portions] });
    }
  }
  const exports = await journal.sealedCopyExports();
  return {
    kasKeyId,
    documents: documents.sort((first, second) => first.id.localeCompare(second.id)),
    unreadable: unreadable.sort((first, second) => first.documentId.localeCompare(second.documentId)),
    sealedCopies: exports.filter((entry) => keysOfExport(entry).includes(kasKeyId)),
    exportsNamingNoKey: exports.filter((entry) => !(KAS_KEY_FIELD in entry.fields)),
  };
}

// The keys an export's entry names: the copy's own, and its portions'.
function keysOfExport(entry: StoredJournalEntry): unknown[] {
  const portionKeys = entry.fields[PORTION_KAS_KEYS_FIELD];
  return [entry.fields[KAS_KEY_FIELD], ...(Array.isArray(portionKeys) ? portionKeys : [])];
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
