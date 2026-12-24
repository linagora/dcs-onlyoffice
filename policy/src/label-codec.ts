import type { Label, LabelRequest } from './labels.ts';
import type { SecurityPolicy } from './spif/model.ts';

// Confidentiality labels as the service handles them, whatever syntax they
// are written in, and the codec of a syntax, which writes a label as text and
// reads one back.

// The two kinds of confidentiality label: the originator's, which nothing
// ever overwrites, and an alternative label under another policy, which
// ADatP-4774.4 generates from it (ADatP-4774.1 §4.2). An alternative label
// has the type of the originator's (ADatP-4774.4 §2.2): its originator is
// whoever generated it, its creation date when, and its review date that of
// the originator label it comes from.
export type LabelKind = 'originator' | 'alternative';

// When a label was created, and when it is to be reviewed.
export interface LabelDates {
  creationDateTime: Date;
  reviewDateTime: Date;
}

// Who a label names as its originator, in one of the forms ADatP-4774
// Appendix 1 Table 9 lists: an e-mail address, or a distinguished name as a
// string.
export interface Originator {
  idType: 'rfc822Name' | 'directoryName';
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
  // The originator's e-mail address, when the label names a single originator
  // by one.
  originatorEmail: string | null;
  // Null unless the label gives both.
  dates: LabelDates | null;
  // Whether its confidentiality information holds what the reader ignores: a
  // privacy mark, or an extension.
  ignoredInformation: boolean;
}

export interface LabelCodec {
  // How the statement of a label assertion says that its label is in this
  // syntax: by its schema, and by the format the platform writes, or one that
  // panels opened before it still write until reloaded.
  statement: { schema: string; format: string; formerFormats: readonly string[] };
  write(kind: LabelKind, policy: SecurityPolicy, label: Label, metadata: LabelMetadata): string;
  // Reverse of write, for a label read from a file or an envelope; null for a
  // text that is no label of that kind in this syntax.
  read(kind: LabelKind, text: string): DesignatedLabel | null;
  // The one form in which the label authority signs a bound label of this
  // syntax: the hash of its label assertion covers it. The XML signature of an
  // Office file's binding has a canonicalisation of its own.
  canonicalForm(text: string): string;
}

// The standards leave the review period to the policy; the review falls at the
// start of the day in UTC.
export function reviewDateFor(creation: Date, reviewPeriodYears: number): Date {
  const review = new Date(creation.getTime());
  review.setUTCFullYear(review.getUTCFullYear() + reviewPeriodYears);
  review.setUTCHours(0, 0, 0, 0);
  return review;
}
