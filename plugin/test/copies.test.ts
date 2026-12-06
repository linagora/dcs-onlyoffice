import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { BodyParagraph } from '../src/commands.ts';
import { type CopyInClear, CopyReports, findCopiesInClear, offersToProtect, sameCopies, type WatchedText, watchedTextsOf } from '../src/copies.ts';
import { parseBodyParagraphs, type StoredPortion } from '../src/portions.ts';
import type { PortionReading } from '../src/readings.ts';

// The numbers of the rule, written out here rather than imported, so that a
// change of them fails the tests: forty consecutive characters make a copy,
// and so does the whole text of a portion of twenty to thirty-nine.
const RUN = 40;
const SHORTEST = 20;

// A text of fictional words, with spaces, which a copy is cut from.
const SENTENCE = 'Alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november';

// What the panel compares of a text: case folded and whitespace removed.
function compared(text: string): string {
  return text.replace(/\s/gu, '').toLowerCase();
}

// Letters that carry no meaning, one after the other, of the length asked.
function letters(length: number): string {
  return 'abcdefghijklmnopqrstuvwxyz'.repeat(Math.ceil(length / 26)).slice(0, length);
}

// A paragraph of the body, which the protection of existing content would take
// unless it is said it would not.
function paragraph(id: string, text: string, protectable = true): BodyParagraph {
  return { id, text, protectable, cells: null };
}

// A row of a workbook's sheet, as the editor gives it: the cells of the row that
// no portion holds, with their columns, which count from the first given unless
// they are, and the text that holds them one after the other.
function row(id: string, cells: readonly string[], columns: readonly number[] = [], protectable = true): BodyParagraph {
  return {
    id,
    text: cells.join('\t'),
    protectable,
    cells: cells.map((text, index) => ({ column: columns[index] ?? index, text })),
  };
}

// A paragraph that holds a piece of text between other text, which cannot
// continue the piece: the marks around it are in no portion.
function paragraphHolding(id: string, piece: string, protectable = true): BodyParagraph {
  return paragraph(id, `§§ ${piece} §§`, protectable);
}

function watch(text: string, portionId = 'portion'): WatchedText[] {
  return [{ portionId, text }];
}

function copiesIn(paragraphs: BodyParagraph[], watched: WatchedText[]): string[] {
  return findCopiesInClear(paragraphs, watched).map((copy) => `${copy.portionId} in ${copy.paragraphId}`);
}

describe('the copies in clear of a portion', () => {
  const longEnough = compared(SENTENCE);

  it('finds a run of forty consecutive characters, and says the portion and the paragraph that hold it', () => {
    const paragraphs = [paragraph('first', 'Unrelated words.'), paragraphHolding('second', longEnough.slice(7, 7 + RUN))];
    assert.deepEqual(findCopiesInClear(paragraphs, watch(SENTENCE)), [{ portionId: 'portion', paragraphId: 'second', protectable: true, cells: null }]);
  });

  it('finds none in a run of thirty-nine characters', () => {
    assert.deepEqual(findCopiesInClear([paragraphHolding('only', longEnough.slice(7, 7 + RUN - 1))], watch(SENTENCE)), []);
  });

  it('finds a run wherever it starts in the portion, and wherever it stands in the paragraph', () => {
    const run = longEnough.slice(longEnough.length - RUN);
    assert.deepEqual(copiesIn([paragraph('only', `Before the end ${run}`)], watch(SENTENCE)), ['portion in only']);
    assert.deepEqual(copiesIn([paragraph('only', `${longEnough.slice(0, RUN)} and what follows`)], watch(SENTENCE)), ['portion in only']);
  });

  it('compares with the case folded and every whitespace removed on both sides', () => {
    const retyped = `${SENTENCE.slice(6, 40).toUpperCase().replaceAll(' ', '  \t')}\n${SENTENCE.slice(40, 60).replaceAll(' ', ' ')}`;
    assert.ok(compared(retyped).length >= RUN);
    assert.deepEqual(copiesIn([paragraph('only', `§§ ${retyped} §§`)], watch(SENTENCE)), ['portion in only']);
    // The portion's own spacing and case do not matter either.
    assert.deepEqual(
      copiesIn([paragraphHolding('only', longEnough.slice(0, RUN))], watch(SENTENCE.toUpperCase().replaceAll(' ', '\n\n  '))),
      ['portion in only'],
    );
  });

  it('compares a text whose accents are composed with one whose accents are written apart', () => {
    const accented = "Zoë Brontë's naïve café façade résumé, déjà vu, and the piñata of São Tomé";
    const apart = accented.normalize('NFD');
    assert.notEqual(apart, accented);
    assert.deepEqual(copiesIn([paragraphHolding('only', apart)], watch(accented)), ['portion in only']);
    assert.deepEqual(copiesIn([paragraphHolding('only', accented)], watch(apart)), ['portion in only']);
  });

  it('finds no copy in two pieces that the portion does not hold one after the other', () => {
    const pieces = `${longEnough.slice(0, 25)} §§ ${longEnough.slice(40, 65)}`;
    assert.deepEqual(copiesIn([paragraph('only', pieces)], watch(SENTENCE)), []);
    // Nor in two paragraphs, which each hold one piece.
    assert.deepEqual(
      copiesIn([paragraphHolding('one', longEnough.slice(0, 25)), paragraphHolding('two', longEnough.slice(25, 50))], watch(SENTENCE)),
      [],
    );
  });

  it('finds a portion of twenty to thirty-nine characters only when its whole text stands in a paragraph', () => {
    for (const length of [SHORTEST, 30, RUN - 1]) {
      const portion = letters(length);
      assert.deepEqual(copiesIn([paragraphHolding('whole', portion)], watch(portion)), ['portion in whole'], `${length} characters`);
      assert.deepEqual(copiesIn([paragraphHolding('part', portion.slice(0, -1))], watch(portion)), [], `${length - 1} of ${length} characters`);
      assert.deepEqual(copiesIn([paragraphHolding('part', portion.slice(1))], watch(portion)), [], `the last ${length - 1} of ${length} characters`);
    }
  });

  it('finds a portion of exactly forty characters by its whole text, which is a run', () => {
    const portion = letters(RUN);
    assert.deepEqual(copiesIn([paragraphHolding('whole', portion)], watch(portion)), ['portion in whole']);
    assert.deepEqual(copiesIn([paragraphHolding('part', portion.slice(1))], watch(portion)), []);
  });

  it('finds no portion of fewer than twenty characters, copied whole or not', () => {
    const portion = letters(SHORTEST - 1);
    assert.deepEqual(copiesIn([paragraphHolding('whole', portion), paragraph('bare', portion)], watch(portion)), []);
    // Whitespace is no character: a text that only has twenty with it is shorter.
    const spaced = `${letters(10)} ${letters(9)}   \n`;
    assert.ok(spaced.length >= SHORTEST);
    assert.deepEqual(copiesIn([paragraphHolding('whole', spaced)], watch(spaced)), []);
  });

  it('counts the characters of a portion that holds line breaks as it would without them', () => {
    const portion = `${letters(15)}\n${letters(15)}\n`;
    assert.deepEqual(copiesIn([paragraphHolding('whole', letters(15) + letters(15))], watch(portion)), ['portion in whole']);
  });

  it('counts for nothing a run made only of digits, punctuation and symbols', () => {
    const figures = '3141592653 5897932384 6264338327 9502884197 1693993751';
    const rule = '-'.repeat(60);
    const marks = '+33 (0)1 23 45 67 89 / 00 11 22 33 44 55 66 77 88 99 €£$ ©® ™ — … ?!';
    for (const portion of [figures, rule, marks, `${figures} ${rule} ${marks}`]) {
      assert.deepEqual(copiesIn([paragraphHolding('same', portion), paragraph('bare', portion)], watch(portion)), [], portion);
    }
    // Nor a short portion made only of them.
    assert.deepEqual(copiesIn([paragraphHolding('same', figures.slice(0, 30))], watch(figures.slice(0, 30))), []);
  });

  it('counts the runs of a portion that hold a letter, and only those', () => {
    const figures = '3141592653 5897932384 6264338327 9502884197 1693993751';
    const portion = `${figures} then words`;
    // The figures alone are no copy, a run that reaches the words is.
    assert.deepEqual(copiesIn([paragraphHolding('figures', figures)], watch(portion)), []);
    assert.deepEqual(copiesIn([paragraphHolding('reaching', `${figures.slice(-39)} then words`)], watch(portion)), ['portion in reaching']);
    assert.deepEqual(copiesIn([paragraphHolding('short', `${figures.slice(-39)} then`)], watch(portion)), ['portion in short']);
  });

  it('finds a copy in a paragraph that holds other text, and in every paragraph that holds one', () => {
    const run = longEnough.slice(3, 3 + RUN + 5);
    const paragraphs = [paragraphHolding('one', run), paragraph('none', 'Nothing of the portion.'), paragraphHolding('three', run.toUpperCase())];
    assert.deepEqual(copiesIn(paragraphs, watch(SENTENCE)), ['portion in one', 'portion in three']);
    // A copy that a paragraph holds twice is one.
    assert.deepEqual(copiesIn([paragraph('twice', `§§ ${run} §§ ${run} §§`)], watch(SENTENCE)), ['portion in twice']);
  });

  it('finds the copies of several portions, a paragraph at a time, the portions in the order given', () => {
    const second = compared('Mike november oscar papa quebec romeo sierra tango uniform victor whiskey');
    const watched: WatchedText[] = [
      { portionId: 'first', text: SENTENCE },
      { portionId: 'second', text: 'Mike november oscar papa quebec romeo sierra tango uniform victor whiskey' },
      { portionId: 'short', text: letters(25) },
    ];
    const paragraphs: BodyParagraph[] = [
      paragraph('a', `§ ${second.slice(0, 45)} § ${letters(25)} § ${longEnough.slice(5, 50)}`),
      paragraph('b', 'Nothing.'),
      paragraph('c', `§ ${longEnough.slice(10, 52)} §`),
    ];
    assert.deepEqual(copiesIn(paragraphs, watched), ['first in a', 'second in a', 'short in a', 'first in c']);
  });

  it('finds the text of a portion typed over two paragraphs only where a paragraph holds forty characters of it', () => {
    const portion = `${SENTENCE}\n${SENTENCE.split(' ').reverse().join(' ')}`;
    const whole = compared(portion);
    assert.deepEqual(copiesIn([paragraphHolding('one', whole.slice(0, 60)), paragraphHolding('two', whole.slice(60))], watch(portion)), ['portion in one', 'portion in two']);
    assert.deepEqual(copiesIn([paragraphHolding('one', whole.slice(0, 30)), paragraphHolding('two', whole.slice(30, 60))], watch(portion)), []);
  });

  it('counts a character beyond the Basic Multilingual Plane once', () => {
    // Deseret capital letters, two UTF-16 code units each.
    const deseret = (length: number): string => Array.from({ length }, (_, index) => String.fromCodePoint(0x10400 + (index % 40))).join('');
    const shortest = deseret(SHORTEST);
    assert.deepEqual(copiesIn([paragraphHolding('whole', shortest)], watch(shortest)), ['portion in whole']);
    const tooShort = deseret(SHORTEST - 1);
    assert.deepEqual(copiesIn([paragraphHolding('whole', tooShort)], watch(tooShort)), []);
    const run = deseret(RUN + 10);
    assert.deepEqual(copiesIn([paragraphHolding('run', Array.from(run).slice(0, RUN).join(''))], watch(run)), ['portion in run']);
    assert.deepEqual(copiesIn([paragraphHolding('almost', Array.from(run).slice(0, RUN - 1).join(''))], watch(run)), []);
  });

  it('finds nothing without portions to watch, or without paragraphs', () => {
    assert.deepEqual(findCopiesInClear([paragraphHolding('only', longEnough)], []), []);
    assert.deepEqual(findCopiesInClear([], watch(SENTENCE)), []);
    assert.deepEqual(findCopiesInClear([paragraph('empty', '')], watch('')), []);
  });

  it('says for each copy whether its paragraph would pass the checks of the protection of existing content', () => {
    const run = longEnough.slice(3, 3 + RUN + 5);
    const paragraphs = [paragraphHolding('free', run), paragraphHolding('refused', run, false), paragraph('none', 'Nothing of the portion.', true)];
    assert.deepEqual(findCopiesInClear(paragraphs, watch(SENTENCE)), [
      { portionId: 'portion', paragraphId: 'free', protectable: true, cells: null },
      { portionId: 'portion', paragraphId: 'refused', protectable: false, cells: null },
    ]);
  });

  it('does not take for protectable a paragraph of more characters than a portion holds', () => {
    // The text of a portion has at most so many characters, which the
    // protection counts as the author would.
    const limit = 20_000;
    const filler = (length: number): string => 'x'.repeat(length - RUN);
    const protectables = [limit - 1, limit, limit + 1].map(
      (length) => findCopiesInClear([paragraph('long', longEnough.slice(0, RUN) + filler(length))], watch(SENTENCE))[0]?.protectable,
    );
    assert.deepEqual(protectables, [true, true, false]);
    // A character beyond the Basic Multilingual Plane counts once.
    const astral = '\u{10400}'.repeat(limit - RUN);
    assert.equal(findCopiesInClear([paragraph('astral', longEnough.slice(0, RUN) + astral)], watch(SENTENCE))[0]?.protectable, true);
    // A paragraph that the editor would refuse stays refused, however short.
    assert.equal(findCopiesInClear([paragraph('refused', longEnough.slice(0, RUN), false)], watch(SENTENCE))[0]?.protectable, false);
  });

  it('tells two lists of copies apart by their portions, their paragraphs, whether they are protectable and their order', () => {
    const first: CopyInClear = { portionId: 'a', paragraphId: 'x', protectable: true, cells: null };
    const second: CopyInClear = { portionId: 'b', paragraphId: 'y', protectable: false, cells: null };
    assert.equal(sameCopies([first, second], [{ ...first }, { ...second }]), true);
    assert.equal(sameCopies([], []), true);
    assert.equal(sameCopies([first, second], [second, first]), false);
    assert.equal(sameCopies([first], [first, second]), false);
    assert.equal(sameCopies([first], [{ ...first, paragraphId: 'z' }]), false);
    assert.equal(sameCopies([first], [{ ...first, protectable: false }]), false);
  });

  it('tells two lists of copies in a row apart by the cells that hold them', () => {
    const copy: CopyInClear = { portionId: 'a', paragraphId: '1:5', protectable: true, cells: { first: 2, last: 3 } };
    assert.equal(sameCopies([copy], [{ ...copy, cells: { first: 2, last: 3 } }]), true);
    assert.equal(sameCopies([copy], [{ ...copy, cells: { first: 2, last: 4 } }]), false);
    assert.equal(sameCopies([copy], [{ ...copy, cells: { first: 1, last: 3 } }]), false);
    assert.equal(sameCopies([copy], [{ ...copy, cells: null }]), false);
    assert.equal(sameCopies([{ ...copy, cells: null }], [copy]), false);
  });
});

// A workbook's row is read as a paragraph is, its cells one after the other,
// and its copy says which cells hold it.
describe('the copies in clear of a portion that the rows of a workbook hold', () => {
  const longEnough = compared(SENTENCE);

  it('finds a run split over the cells of a row, though no cell holds one, and says which cells hold it', () => {
    // Twenty-five characters of the portion in one cell, and the twenty-five
    // that follow in the next: neither is a run, together they are.
    const first = longEnough.slice(0, 25);
    const second = longEnough.slice(25, 50);
    assert.deepEqual(copiesIn([row('1:5', [first])], watch(SENTENCE)), []);
    assert.deepEqual(copiesIn([row('1:5', [second])], watch(SENTENCE)), []);
    assert.deepEqual(findCopiesInClear([row('1:5', ['Item 12', first, second, 'Unrelated note'], [0, 2, 3, 6])], watch(SENTENCE)), [
      { portionId: 'portion', paragraphId: '1:5', protectable: true, cells: { first: 2, last: 3 } },
    ]);
  });

  it('finds a run split over three cells, the middle one holding a few characters', () => {
    const cells = [longEnough.slice(5, 20), longEnough.slice(20, 23), longEnough.slice(23, 45)];
    assert.equal(cells.join('').length, RUN);
    assert.deepEqual(findCopiesInClear([row('2:9', cells, [1, 2, 3])], watch(SENTENCE)), [
      { portionId: 'portion', paragraphId: '2:9', protectable: true, cells: { first: 1, last: 3 } },
    ]);
    // One character fewer, and the cells hold no run.
    assert.deepEqual(copiesIn([row('2:9', [cells[0] ?? '', cells[1] ?? '', (cells[2] ?? '').slice(1)])], watch(SENTENCE)), []);
  });

  it('says the one cell that holds a copy, among cells that hold none', () => {
    const copy = longEnough.slice(3, 3 + RUN + 5);
    assert.deepEqual(findCopiesInClear([row('1:2', ['Item 12', copy, 'Other note'], [4, 7, 9])], watch(SENTENCE)), [
      { portionId: 'portion', paragraphId: '1:2', protectable: true, cells: { first: 7, last: 7 } },
    ]);
  });

  it('finds no copy in the cells of a row that hold two pieces the portion does not hold one after the other', () => {
    const pieces = [longEnough.slice(0, 25), longEnough.slice(40, 65)];
    assert.deepEqual(copiesIn([row('1:5', pieces)], watch(SENTENCE)), []);
    // Nor in the same cells of two rows, which each hold one piece.
    assert.deepEqual(copiesIn([row('1:5', [pieces[0] ?? '']), row('1:6', [pieces[1] ?? ''])], watch(SENTENCE)), []);
  });

  it('compares the cells with the case folded and the spacing removed, as it does a paragraph', () => {
    const retyped = [SENTENCE.slice(6, 30).toUpperCase().replaceAll(' ', '  \t'), `\n${SENTENCE.slice(30, 60)}`];
    assert.ok(compared(retyped.join('')).length >= RUN);
    assert.deepEqual(copiesIn([row('1:5', retyped)], watch(SENTENCE)), ['portion in 1:5']);
  });

  it('finds the whole text of a portion of twenty to thirty-nine characters, in one cell or across cells', () => {
    for (const length of [SHORTEST, 30, RUN - 1]) {
      const portion = letters(length);
      assert.deepEqual(copiesIn([row('1:1', ['Item', portion])], watch(portion)), ['portion in 1:1'], `${length} characters in a cell`);
      assert.deepEqual(
        findCopiesInClear([row('1:1', ['Item', portion.slice(0, 7), portion.slice(7)], [1, 4, 5])], watch(portion)),
        [{ portionId: 'portion', paragraphId: '1:1', protectable: true, cells: { first: 4, last: 5 } }],
        `${length} characters across two cells`,
      );
      assert.deepEqual(copiesIn([row('1:1', [portion.slice(0, 7), portion.slice(8)])], watch(portion)), [], `${length - 1} of ${length} characters`);
    }
  });

  it('finds nothing in a row of numbers alone, however many cells hold them', () => {
    const figures = '3141592653 5897932384 6264338327 9502884197 1693993751';
    assert.deepEqual(copiesIn([row('1:5', ['3141592653 5897932384', '6264338327 9502884197', '1693993751'])], watch(figures)), []);
    // The figures with a letter among them are a copy, wherever the letter is.
    assert.deepEqual(copiesIn([row('1:5', ['3141592653 5897932384', '6264338327 9502884197', '1693993751 a'])], watch(`${figures} a`)), ['portion in 1:5']);
  });

  it('says the cells from the first copy of a portion to the last, when a row holds it more than once', () => {
    const copy = longEnough.slice(3, 3 + RUN + 5);
    assert.deepEqual(findCopiesInClear([row('1:3', [copy, 'Between', copy, 'After'])], watch(SENTENCE)), [
      { portionId: 'portion', paragraphId: '1:3', protectable: true, cells: { first: 0, last: 2 } },
    ]);
  });

  it('tells the cells of each portion apart, when a row holds the copies of several', () => {
    const second = compared('Mike november oscar papa quebec romeo sierra tango uniform victor whiskey');
    const watched: WatchedText[] = [
      { portionId: 'first', text: SENTENCE },
      { portionId: 'second', text: 'Mike november oscar papa quebec romeo sierra tango uniform victor whiskey' },
    ];
    assert.deepEqual(findCopiesInClear([row('3:8', [longEnough.slice(5, 50), 'Between', second.slice(0, 45)], [0, 1, 2])], watched), [
      { portionId: 'first', paragraphId: '3:8', protectable: true, cells: { first: 0, last: 0 } },
      { portionId: 'second', paragraphId: '3:8', protectable: true, cells: { first: 2, last: 2 } },
    ]);
  });

  it('counts a character beyond the Basic Multilingual Plane once, where a copy starts and ends among the cells', () => {
    // Deseret capital letters, two UTF-16 code units each.
    const portion = Array.from({ length: RUN + 10 }, (_, index) => String.fromCodePoint(0x10400 + (index % 40))).join('');
    const characters = Array.from(portion);
    const cells = ['x', characters.slice(0, 20).join(''), characters.slice(20, 45).join('')];
    assert.deepEqual(findCopiesInClear([row('1:4', cells, [3, 4, 5])], watch(portion)), [
      { portionId: 'portion', paragraphId: '1:4', protectable: true, cells: { first: 4, last: 5 } },
    ]);
  });

  it('says for each copy whether its row would pass the checks of the protection of existing content', () => {
    const copy = longEnough.slice(3, 3 + RUN + 5);
    assert.deepEqual(
      findCopiesInClear([row('1:2', [copy]), row('1:3', [copy], [], false)], watch(SENTENCE)).map(({ paragraphId, protectable }) => `${paragraphId} ${protectable}`),
      ['1:2 true', '1:3 false'],
    );
    // A row of more characters than a portion holds is never protectable.
    const long = row('1:4', [copy, 'x'.repeat(20_000)]);
    assert.equal(findCopiesInClear([long], watch(SENTENCE))[0]?.protectable, false);
  });

  it('finds a copy in a row among paragraphs, and in a paragraph among rows, each as it is read', () => {
    const copy = longEnough.slice(3, 3 + RUN + 5);
    assert.deepEqual(findCopiesInClear([paragraph('first', `§§ ${copy} §§`), row('1:2', [copy])], watch(SENTENCE)), [
      { portionId: 'portion', paragraphId: 'first', protectable: true, cells: null },
      { portionId: 'portion', paragraphId: '1:2', protectable: true, cells: { first: 0, last: 0 } },
    ]);
  });
});

// What the editor answers when the panel asks for the content where a copy may
// stand, which the panel takes as it is only when it is shaped as expected.
describe('the content that the editor gives for the panel to look for copies in clear', () => {
  it('is the paragraphs of a text document, each with whether the protection of existing content would take it', () => {
    const answer = {
      status: 'read',
      paragraphs: [
        { id: '1_713', text: 'First paragraph', protectable: true, cells: null },
        { id: '714', text: 'Second paragraph', protectable: false, cells: null },
      ],
      selected: true,
    };
    assert.deepEqual(parseBodyParagraphs(answer), answer);
  });

  it('is the rows of a workbook, each with its cells and their columns', () => {
    const answer = {
      status: 'read',
      paragraphs: [{ id: '1:12', text: 'First\tSecond', protectable: true, cells: [{ column: 5, text: 'First' }, { column: 6, text: 'Second' }] }],
      selected: false,
    };
    assert.deepEqual(parseBodyParagraphs(answer), answer);
  });

  it('takes a paragraph that the editor does not say it would protect for one that it would not', () => {
    const answer = { status: 'read', paragraphs: [{ id: '1_713', text: 'A paragraph' }, { id: '1_714', text: 'Another', protectable: 'yes' }], selected: false };
    assert.deepEqual(parseBodyParagraphs(answer), {
      status: 'read',
      paragraphs: [
        { id: '1_713', text: 'A paragraph', protectable: false, cells: null },
        { id: '1_714', text: 'Another', protectable: false, cells: null },
      ],
      selected: false,
    });
  });

  it('leaves out a paragraph or a row that is not shaped as expected, and keeps the others', () => {
    const answer = {
      status: 'read',
      paragraphs: [
        { id: '1:1', text: 'Not a list of cells', protectable: true, cells: 'First' },
        { id: '1:2', text: 'A cell without a column', protectable: true, cells: [{ text: 'First' }] },
        { id: '1:3', text: 'A cell at a column that is no number', protectable: true, cells: [{ column: '5', text: 'First' }] },
        { id: '1:4', text: 'A cell without text', protectable: true, cells: [{ column: 5 }] },
        { id: 12, text: 'An identifier that is no text', protectable: true, cells: null },
        { id: '1:5', protectable: true, cells: null },
        'Not even an object',
        { id: '1:6', text: 'A row that is fine', protectable: true, cells: [{ column: 0, text: 'A row that is fine' }] },
      ],
      selected: true,
    };
    const reading = parseBodyParagraphs(answer);
    assert.deepEqual(reading, {
      status: 'read',
      paragraphs: [{ id: '1:6', text: 'A row that is fine', protectable: true, cells: [{ column: 0, text: 'A row that is fine' }] }],
      selected: true,
    });
  });

  it('is nothing read, in a workbook whose author types in a cell', () => {
    assert.deepEqual(parseBodyParagraphs({ status: 'cell-being-edited' }), { status: 'cell-being-edited' });
  });

  it('is no usable answer when it is not shaped as expected', () => {
    for (const answer of [null, undefined, 'read', 12, {}, { status: 'unknown' }, { status: 'read' }, { status: 'read', paragraphs: 'none', selected: false }, { status: 'read', paragraphs: [] }]) {
      assert.equal(parseBodyParagraphs(answer), null, JSON.stringify(answer));
    }
  });
});

describe('the copies in clear that the panel reports to the portal', () => {
  // A copy the panel found, with the label it shows for the portion copied.
  const found = (portionId: string, paragraphId: string, protectable = true): { copy: CopyInClear; labelCode: string } => ({
    copy: { portionId, paragraphId, protectable, cells: null },
    labelCode: 'DEMO-FR:2/1.1',
  });
  const named = (reports: { found: { copy: CopyInClear } }[]): string[] =>
    reports.map(({ found: { copy } }) => `${copy.portionId} in ${copy.paragraphId}`);
  // What the panel reports at each look, with what it keeps between them. The
  // portal accepts every report, except those that the looks of `refused`,
  // counted from 0, sent.
  const reportsOver = (looks: { copy: CopyInClear; labelCode: string }[][], refused: readonly number[] = []): string[][] => {
    const reports = new CopyReports();
    return looks.map((look, index) => {
      const sent = reports.next(look);
      if (refused.includes(index)) {
        for (const { attempt } of sent) {
          reports.failed(attempt);
        }
      }
      return named(sent);
    });
  };

  it('reports a copy when it is first found, and not again while later looks find it still', () => {
    const copy = found('portion', 'paragraph');
    assert.deepEqual(reportsOver([[copy], [copy], [copy]]), [['portion in paragraph'], [], []]);
  });

  it('reports a copy again when it comes back after a look that did not find it', () => {
    const copy = found('portion', 'paragraph');
    assert.deepEqual(reportsOver([[copy], [], [copy], [copy]]), [['portion in paragraph'], [], ['portion in paragraph'], []]);
  });

  it('knows a copy by its portion and its paragraph: another of either is another copy', () => {
    const first = found('portion', 'paragraph');
    const otherParagraph = found('portion', 'other');
    const otherPortion = found('other', 'paragraph');
    assert.deepEqual(reportsOver([[first], [first, otherParagraph], [first, otherParagraph, otherPortion]]), [
      ['portion in paragraph'],
      ['portion in other'],
      ['other in paragraph'],
    ]);
  });

  it('keeps reporting only the copies that are new, whichever of several leaves and returns', () => {
    const first = found('portion', 'one');
    const second = found('portion', 'two');
    assert.deepEqual(reportsOver([[first, second], [second], [first, second]]), [['portion in one', 'portion in two'], [], ['portion in one']]);
  });

  it('does not report a copy again because its paragraph became protectable or stopped being so', () => {
    assert.deepEqual(reportsOver([[found('portion', 'paragraph', true)], [found('portion', 'paragraph', false)], [found('portion', 'paragraph', true)]]), [
      ['portion in paragraph'],
      [],
      [],
    ]);
  });

  it('reports a copy once however many times a look lists it', () => {
    const copy = found('portion', 'paragraph');
    assert.deepEqual(reportsOver([[copy, copy]]), [['portion in paragraph']]);
  });

  it('reports nothing for a panel that finds no copy', () => {
    assert.deepEqual(reportsOver([[], []]), [[], []]);
  });

  it('gives each copy to report with what the panel knows of it, so that the report names the label', () => {
    const copy = { ...found('portion', 'paragraph'), labelCode: 'DEMO-FR:2/2.1' };
    assert.deepEqual(new CopyReports().next([copy]), [{ attempt: 1, found: copy }]);
  });

  it('reports a copy again at the next look that finds it, for as long as the portal does not accept the report', () => {
    const copy = found('portion', 'paragraph');
    const again = ['portion in paragraph'];
    assert.deepEqual(reportsOver([[copy], [copy], [copy], [copy]], [0, 1]), [again, again, again, []]);
  });

  it('does not report again a copy whose report is still waiting for an answer', () => {
    const reports = new CopyReports();
    const copy = found('portion', 'paragraph');
    const [first] = reports.next([copy]);
    assert.ok(first);
    assert.deepEqual(named(reports.next([copy])), []);
    assert.deepEqual(named(reports.next([copy])), []);
    reports.failed(first.attempt);
    assert.deepEqual(named(reports.next([copy])), ['portion in paragraph']);
  });

  it('does not retry the report of a copy that is gone by the next look, and reports the copy once it comes back', () => {
    const copy = found('portion', 'paragraph');
    const again = ['portion in paragraph'];
    assert.deepEqual(reportsOver([[copy], [], [], [copy], [copy]], [0]), [again, [], [], again, []]);
  });

  it('keeps a copy that came back as told when an earlier report of it fails late', () => {
    const reports = new CopyReports();
    const copy = found('portion', 'paragraph');
    const [first] = reports.next([copy]);
    assert.ok(first);
    reports.next([]);
    assert.deepEqual(named(reports.next([copy])), ['portion in paragraph']);
    reports.failed(first.attempt);
    assert.deepEqual(named(reports.next([copy])), []);
  });

  it('forgets only the report that failed, among those of several copies', () => {
    const first = found('portion', 'one');
    const second = found('portion', 'two');
    const reports = new CopyReports();
    const [one] = reports.next([first, second]);
    assert.ok(one);
    reports.failed(one.attempt);
    assert.deepEqual(named(reports.next([first, second])), ['portion in one']);
  });
});

describe('the warning of a copy in clear that offers to protect its paragraph', () => {
  const copy: CopyInClear = { portionId: 'portion', paragraphId: 'paragraph', protectable: true, cells: null };
  const GIVABLE = new Set(['DEMO-FR:2/1.1', 'DEMO-FR:2/2.1']);

  it('offers it for a paragraph that the protection would take, under a label that the person may give', () => {
    assert.equal(offersToProtect(copy, 'DEMO-FR:2/1.1', GIVABLE), true);
  });

  it('offers Show only for a paragraph that the protection would refuse', () => {
    assert.equal(offersToProtect({ ...copy, protectable: false }, 'DEMO-FR:2/1.1', GIVABLE), false);
  });

  it('offers Show only when the person may not give the label of the portion copied, since the protection could not be confirmed', () => {
    assert.equal(offersToProtect(copy, 'DEMO-FR:2/1.2', GIVABLE), false);
    assert.equal(offersToProtect(copy, 'DEMO-FR:2/1.1', new Set()), false);
  });

  it('offers Show only to a person who may give no label', () => {
    assert.equal(offersToProtect(copy, 'DEMO-FR:2/1.1', null), false);
  });
});

describe('the portions the panel watches for copies in clear', () => {
  const portion = (id: string, labelCode: string): StoredPortion => ({
    id,
    labelCode,
    partLabelCode: labelCode,
    partLabelXml: null,
    version: 1,
    content: null,
    internalId: `${id}-handle`,
  });
  const opened = (text: string): PortionReading => ({
    status: 'opened',
    text,
    boundLabel: { status: 'invalid' },
    labelSigned: true,
    partLabel: { status: 'invalid' },
    checkedLabelCode: 'DEMO-FR:2/1.1',
  });
  const MORE_RESTRICTIVE = new Set(['DEMO-FR:2/1.1']);

  it('are those whose label is more restrictive than the base label and whose text the panel holds', () => {
    const portions = [portion('open', 'DEMO-FR:2/1.1'), portion('old', 'DEMO-FR:2/1.1'), portion('lower', 'DEMO-FR:2')];
    const readings = new Map<string, PortionReading>([
      ['open', opened('Text of an opened portion')],
      ['old', { status: 'unencrypted', text: 'Text of a portion written before encryption' }],
      ['lower', opened('Text of a portion that is no more restrictive')],
    ]);
    assert.deepEqual(watchedTextsOf(portions, readings, MORE_RESTRICTIVE), [
      { portionId: 'open', text: 'Text of an opened portion' },
      { portionId: 'old', text: 'Text of a portion written before encryption' },
    ]);
  });

  it('are none where the panel cannot read a portion, or has not read it yet', () => {
    const portions = ['denied', 'failed', 'mislabelled', 'unavailable', 'unreadable', 'waiting'].map((id) => portion(id, 'DEMO-FR:2/1.1'));
    const readings = new Map<string, PortionReading>([
      ['denied', { status: 'denied' }],
      ['failed', { status: 'failed', reason: 'The key service is unreachable', retry: true }],
      ['mislabelled', { status: 'mislabelled' }],
      ['unavailable', { status: 'unavailable' }],
      ['unreadable', { status: 'unencrypted', text: null }],
    ]);
    assert.deepEqual(watchedTextsOf(portions, readings, MORE_RESTRICTIVE), []);
  });

  it('are none while no label is more restrictive than the base label', () => {
    const portions = [portion('open', 'DEMO-FR:2/1.1')];
    const readings = new Map<string, PortionReading>([['open', opened('Text of an opened portion')]]);
    assert.deepEqual(watchedTextsOf(portions, readings, new Set()), []);
  });
});
