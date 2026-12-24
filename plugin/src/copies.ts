import type { BodyParagraph, CellSpan, RowCell } from './commands.ts';
import { exceedsPortionTextLimit, type StoredPortion } from './portions.ts';
import type { PortionReading } from './readings.ts';

// What counts as a copy in clear of a portion's text, found in the document's
// own content: a run of this many consecutive characters of the portion's
// text, or, for a portion of fewer characters than a run but not fewer than
// the shortest, the whole of its text. A portion of fewer characters than the
// shortest is never copied, since a few characters say too little of it. A run
// made only of digits, punctuation and symbols counts for nothing either, as
// a table of figures or a rule of dashes may be common to the document and a
// portion without being a copy. Both sides are compared in one Unicode form,
// with the case folded and every whitespace removed, so that a copy that was
// retyped, reflowed or pasted from a source that writes accents apart is still
// one. A workbook's row is read as a paragraph is, its cells one after the
// other, so that a run may stand across them.
export const COPY_RUN_LENGTH = 40;
export const SHORTEST_COPIED_PORTION_LENGTH = 20;

// A portion whose text the panel holds, which it watches for copies in clear.
export interface WatchedText {
  portionId: string;
  text: string;
}

// A copy in clear of a portion's text, with the paragraph, or the workbook's
// row, that holds it, and whether that paragraph or row would pass the checks
// of the protection of existing content, so that the panel may offer to
// protect it. In a row, `cells` tells which of its cells hold the copy, which
// the panel selects to show it and to protect it; it is null in a paragraph.
export interface CopyInClear {
  portionId: string;
  paragraphId: string;
  protectable: boolean;
  cells: CellSpan | null;
}

// A run of text that counts holds a character that is none of a digit, a
// punctuation mark or a symbol.
const COUNTS_AS_TEXT = /[^\p{N}\p{P}\p{S}]/u;

// The identifiers of the portions whose label is one of those given.
export function portionIdsLabelledAmong(portions: readonly StoredPortion[], labelCodes: readonly string[]): ReadonlySet<string> {
  return new Set(portions.filter((portion) => labelCodes.includes(portion.labelCode)).map((portion) => portion.id));
}

// The portions to watch: those that the policy service last found more
// restrictive than the base label, given by their identifiers, and whose text
// the panel holds, which it does for a portion that its reader opened, and for
// one written before encryption. A portion whose label changes is watched as
// before until the policy service answers for its new label: the copy guard
// would otherwise forget a copy that stays, and tell the journal of it again.
export function watchedTextsOf(
  portions: readonly StoredPortion[],
  readings: ReadonlyMap<string, PortionReading>,
  moreRestrictivePortionIds: ReadonlySet<string>,
): WatchedText[] {
  return portions.flatMap((portion) => {
    const reading = readings.get(portion.id);
    const text = reading?.status === 'opened' || reading?.status === 'unencrypted' ? reading.text : null;
    return text !== null && moreRestrictivePortionIds.has(portion.id) ? [{ portionId: portion.id, text }] : [];
  });
}

// The copies in clear of the watched portions' texts that the paragraphs hold:
// one for each portion and each paragraph that holds a copy of it, in the
// order of the paragraphs and, within a paragraph, of the portions, each with
// whether its paragraph would pass the checks of the protection of existing
// content. A workbook's row holds a copy as a paragraph does, across its
// cells, and the copy says which cells hold it: from the one that holds the
// first character of the first copy of the portion in the row to the one that
// holds the last character of the last.
export function findCopiesInClear(paragraphs: readonly BodyParagraph[], watched: readonly WatchedText[]): CopyInClear[] {
  // The runs of the portions' texts that count, with the portions that hold
  // each of them, and the texts of the shorter portions, which count whole.
  const holders = new Map<string, string[]>();
  const wholes: { portionId: string; text: string; length: number }[] = [];
  for (const { portionId, text } of watched) {
    const compared = comparedText(text);
    const length = Array.from(compared).length;
    if (length < SHORTEST_COPIED_PORTION_LENGTH) {
      continue;
    }
    if (length < COPY_RUN_LENGTH) {
      if (COUNTS_AS_TEXT.test(compared)) {
        wholes.push({ portionId, text: compared, length });
      }
      continue;
    }
    for (const { run } of runsOf(compared)) {
      if (!COUNTS_AS_TEXT.test(run)) {
        continue;
      }
      const holding = holders.get(run);
      if (holding === undefined) {
        holders.set(run, [portionId]);
      } else if (!holding.includes(portionId)) {
        holding.push(portionId);
      }
    }
  }
  if (holders.size === 0 && wholes.length === 0) {
    return [];
  }
  const order = [...new Set(watched.map(({ portionId }) => portionId))];
  const copies: CopyInClear[] = [];
  for (const paragraph of paragraphs) {
    // A row's cells are compared one by one, and read one after the other.
    const pieces = paragraph.cells === null ? null : paragraph.cells.map((cell) => comparedText(cell.text));
    const compared = pieces === null ? comparedText(paragraph.text) : pieces.join('');
    // Where the copies of each portion stand in the compared text, in
    // characters: only a row needs it, to tell the cells that hold them.
    const found = new Map<string, { start: number; end: number }>();
    const note = (portionId: string, start: number, end: number): void => {
      const known = found.get(portionId);
      found.set(portionId, known === undefined ? { start, end } : { start: Math.min(known.start, start), end: Math.max(known.end, end) });
    };
    for (const whole of wholes) {
      for (const start of occurrencesOf(whole.text, compared)) {
        note(whole.portionId, start, start + whole.length);
        if (pieces === null) {
          break;
        }
      }
    }
    for (const { start, run } of holders.size === 0 ? [] : runsOf(compared)) {
      for (const portionId of holders.get(run) ?? NO_PORTION_IDS) {
        note(portionId, start, start + COPY_RUN_LENGTH);
      }
      if (pieces === null && found.size === order.length) {
        break;
      }
    }
    if (found.size === 0) {
      continue;
    }
    // A portion holds at most so many characters, which the protection
    // would refuse the paragraph for.
    const protectable = paragraph.protectable && !exceedsPortionTextLimit(paragraph.text);
    for (const portionId of order) {
      const extent = found.get(portionId);
      if (extent !== undefined) {
        const cells = paragraph.cells === null || pieces === null ? null : cellsHolding(paragraph.cells, pieces, extent);
        copies.push({ portionId, paragraphId: paragraph.id, protectable, cells });
      }
    }
  }
  return copies;
}

// The cells of a row from the one that holds the first character of a stretch
// of its compared text, in characters, to the one that holds the last; each
// cell's compared text is the piece at its position. null if the stretch lies
// in none, which the row's own pieces never give.
function cellsHolding(cells: readonly RowCell[], pieces: readonly string[], stretch: { start: number; end: number }): CellSpan | null {
  const ends: number[] = [];
  let total = 0;
  for (const piece of pieces) {
    total += Array.from(piece).length;
    ends.push(total);
  }
  const first = cells[ends.findIndex((end) => end > stretch.start)];
  const last = cells[ends.findIndex((end) => end >= stretch.end)];
  return first === undefined || last === undefined ? null : { first: first.column, last: last.column };
}

// Whether the warning of a copy offers to protect the paragraph that holds it:
// the paragraph would pass the checks of the protection of existing content,
// and the person may give the label of the portion that the copy came from,
// which a protection that a warning starts is made under, without a choice of
// another. `givable` holds the codes of the labels the person may give, null
// for a person who may give none, such as a reader of the document.
export function offersToProtect(copy: CopyInClear, labelCode: string, givable: ReadonlySet<string> | null): boolean {
  return copy.protectable && givable !== null && givable.has(labelCode);
}

// Whether two copies stand in the same cells of a row, or both in a paragraph.
export function sameCells(left: CellSpan | null, right: CellSpan | null): boolean {
  return left === null || right === null ? left === right : left.first === right.first && left.last === right.last;
}

// Whether two lists give the same copies, in the same order, each as
// protectable as in the other, and in a row, in the same cells.
export function sameCopies(left: readonly CopyInClear[], right: readonly CopyInClear[]): boolean {
  return (
    left.length === right.length &&
    left.every((copy, index) => {
      const other = right[index];
      return (
        copy.portionId === other?.portionId &&
        copy.paragraphId === other.paragraphId &&
        copy.protectable === other.protectable &&
        sameCells(copy.cells, other.cells)
      );
    })
  );
}

// A copy is known by the portion it copies and the paragraph that holds it,
// for as long as it stays: whether its paragraph is protectable may change.
function copyKeyOf(copy: CopyInClear): string {
  return JSON.stringify([copy.portionId, copy.paragraphId]);
}

// What a panel has told the portal of the copies in clear it found, so that
// the portal hears of each copy once while the copy stays, and once more if
// it comes back after a look that did not find it. A copy counts as told from
// the moment its report is sent, so that an answer that is slow to come does
// not make the next look send it again; a report that the portal did not
// accept is forgotten, and its copy told again at the next look that finds it,
// since the journal would otherwise miss a copy for as long as it stays.
export class CopyReports {
  // The attempt that told each copy, by the copy's key: a late failure of an
  // earlier attempt must not forget a copy told since.
  readonly #told = new Map<string, number>();
  #attempts = 0;

  // The copies of a look that the portal has not been told of, each with the
  // attempt that tells it. The copies the look does not find are forgotten.
  next<Found extends { copy: CopyInClear }>(found: readonly Found[]): { attempt: number; found: Found }[] {
    const staying = new Set(found.map(({ copy }) => copyKeyOf(copy)));
    for (const key of this.#told.keys()) {
      if (!staying.has(key)) {
        this.#told.delete(key);
      }
    }
    const reports: { attempt: number; found: Found }[] = [];
    for (const candidate of found) {
      const key = copyKeyOf(candidate.copy);
      if (!this.#told.has(key)) {
        this.#attempts += 1;
        this.#told.set(key, this.#attempts);
        reports.push({ attempt: this.#attempts, found: candidate });
      }
    }
    return reports;
  }

  // The portal did not accept the report that an attempt sent.
  failed(attempt: number): void {
    for (const [key, told] of this.#told) {
      if (told === attempt) {
        this.#told.delete(key);
      }
    }
  }
}

const NO_PORTION_IDS: readonly string[] = [];

function comparedText(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(/\s/gu, '');
}

// The runs of consecutive characters of a text, one starting at each of its
// characters that leaves room for a whole run, with where it starts. A
// character is a code point, so that an emoji counts once.
function* runsOf(text: string): Generator<{ start: number; run: string }> {
  const characters = Array.from(text);
  // Unless the text holds a character beyond the Basic Multilingual Plane, a
  // run is a slice of the text itself.
  const plain = characters.length === text.length;
  for (let start = 0; start + COPY_RUN_LENGTH <= characters.length; start += 1) {
    yield { start, run: plain ? text.slice(start, start + COPY_RUN_LENGTH) : characters.slice(start, start + COPY_RUN_LENGTH).join('') };
  }
}

// Where a text stands in another, one place after the other, each given in
// characters, as code points.
function* occurrencesOf(text: string, inText: string): Generator<number> {
  for (let at = inText.indexOf(text); at !== -1; at = inText.indexOf(text, at + 1)) {
    yield Array.from(inText.slice(0, at)).length;
  }
}
