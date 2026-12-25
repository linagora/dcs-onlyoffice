import type { Label, LabelRequest } from './labels.ts';
import type { SecurityPolicy } from './spif/model.ts';

// Confidentiality labels as the service handles them, whatever syntax they
// are written in, and the codec of a syntax, which writes an originator label
// as text and reads one back.

// When a label was created, and when it is to be reviewed.
export interface LabelDates {
  creationDateTime: Date;
  reviewDateTime: Date;
}

// The forms in which a label names its originator that the service writes and
// reads, among those ADatP-4774 Appendix 1 Table 9 lists: an e-mail address,
// or a distinguished name as a string.
export const ORIGINATOR_ID_TYPES = ['rfc822Name', 'directoryName'] as const;

// Who a label names as its originator.
export interface Originator {
  idType: (typeof ORIGINATOR_ID_TYPES)[number];
  name: string;
}

export interface LabelMetadata extends LabelDates {
  originator: Originator | null;
}

// The label that a text designates: its policy's name and identifier, and the
// label in the policy's names, still to be validated against it.
export interface DesignatedLabel {
  policy: string;
  // The policy's OID as a URI, urn:oid:…, when the label gives it.
  policyUri: string | null;
  request: LabelRequest;
  // Null unless the label names a single originator, in one of the forms that
  // the service writes.
  originator: Originator | null;
  // Null unless the label gives both.
  dates: LabelDates | null;
}

export interface LabelCodec {
  // How the statement of a label assertion says that its label is in this
  // syntax: by its schema, and by the format the platform writes, or one that
  // panels opened before it still write until reloaded.
  statement: { schema: string; format: string; formerFormats: readonly string[] };
  write(policy: SecurityPolicy, label: Label, metadata: LabelMetadata): string;
  // Reverse of write, for a label read from a file or an envelope; null for a
  // text that is no originator label in this syntax.
  read(text: string): DesignatedLabel | null;
  // Why the label authority does not sign a text that reads as that label of
  // the policy, null when it does: it signs nothing that read leaves out.
  signatureRefusal(text: string, policy: SecurityPolicy, label: Label): string | null;
}

// A date and time as a label writes it, in either syntax.
export function formatDateTime(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// The dates that a label gives as text, null unless it gives both.
export function readDates(creation: string | null, review: string | null): LabelDates | null {
  const creationDateTime = parseDateTime(creation);
  const reviewDateTime = parseDateTime(review);
  return creationDateTime === null || reviewDateTime === null ? null : { creationDateTime, reviewDateTime };
}

// Reverse of formatDateTime, null when the label gives none, or one that
// reads as no date.
function parseDateTime(text: string | null): Date | null {
  const date = text === null || text === '' ? null : new Date(text);
  return date === null || Number.isNaN(date.getTime()) ? null : date;
}

// The standards leave the review period to the policy; the review falls at the
// start of the day in UTC.
export function reviewDateFor(creation: Date, reviewPeriodYears: number): Date {
  const review = new Date(creation.getTime());
  review.setUTCFullYear(review.getUTCFullYear() + reviewPeriodYears);
  review.setUTCHours(0, 0, 0, 0);
  return review;
}
