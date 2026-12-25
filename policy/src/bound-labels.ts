import { jsonLabelCodec } from './adatp4774-json.ts';
import { xmlLabelCodec } from './adatp4774.ts';
import type { DesignatedLabel, LabelCodec, LabelMetadata } from './label-codec.ts';
import type { Label } from './labels.ts';
import type { SecurityPolicy } from './spif/model.ts';

// The labels bound in the envelopes of portions and of sealed copies, in the
// statement of a label assertion. A mission's profile names the syntax of
// those that the platform writes; it reads each syntax everywhere (ADR 0028).

// The syntaxes, as a mission's profile names them.
export const LABEL_SYNTAXES = ['xml', 'json'] as const;
export type LabelSyntax = (typeof LABEL_SYNTAXES)[number];

// The syntax of the labels bound outside any mission, and in a mission
// without a profile in force.
export const DEFAULT_LABEL_SYNTAX: LabelSyntax = 'xml';

const CODECS: Readonly<Record<LabelSyntax, LabelCodec>> = { xml: xmlLabelCodec, json: jsonLabelCodec };
export const BOUND_LABEL_CODECS: readonly LabelCodec[] = LABEL_SYNTAXES.map((syntax) => CODECS[syntax]);

// The statement of a label assertion: a label, as text, and what names the
// syntax it is in.
export interface LabelStatement {
  format: string;
  schema: string;
  value: string;
}

// The statement that binds a label in a syntax.
export function labelStatement(syntax: LabelSyntax, policy: SecurityPolicy, label: Label, metadata: LabelMetadata): LabelStatement {
  return statementIn(syntax, CODECS[syntax].write(policy, label, metadata));
}

// The statement that binds, in each syntax, the label that a file holds as
// an ADatP-4774 element: the element itself, and the same label in JSON, with
// the originator and the dates that the element gives.
export function statementsOfElement(xml: string, policy: SecurityPolicy, label: Label, metadata: LabelMetadata): Readonly<Record<LabelSyntax, LabelStatement>> {
  return { xml: statementIn('xml', xml), json: labelStatement('json', policy, label, metadata) };
}

function statementIn(syntax: LabelSyntax, value: string): LabelStatement {
  const { format, schema } = CODECS[syntax].statement;
  return { format, schema, value };
}

// The label that a bound label designates, whatever syntax it is written in;
// null for a text that is an originator label in none of them.
export function readBoundLabel(text: string): DesignatedLabel | null {
  for (const codec of BOUND_LABEL_CODECS) {
    const label = codec.read(text);
    if (label !== null) {
      return label;
    }
  }
  return null;
}
