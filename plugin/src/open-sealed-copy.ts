import { EnvelopeClient } from './envelopes.ts';
import { policyService } from './policy.ts';
import { SealedCopyReader, type SealedCopyReading } from './sealed-copies.ts';

// The upload page loads this module only when a person chooses a sealed copy,
// which brings the OpenTDF SDK along: the home page never pays for it
// otherwise.
let reader: SealedCopyReader | null = null;

// Opens a sealed copy in this browser, with the OpenTDF platform that the page
// names. The reader stays for the page's life, with what it learned of the
// label authority's keys and of the labels it was asked about.
export async function openSealedCopy(copy: Uint8Array, opentdfUrl: string): Promise<SealedCopyReading> {
  reader ??= new SealedCopyReader(new EnvelopeClient(opentdfUrl), policyService);
  return reader.read(copy);
}
