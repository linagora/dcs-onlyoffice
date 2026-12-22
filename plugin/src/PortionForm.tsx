import type { JSX, RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { SelectedContent, SelectionReading, SelectionRefusal } from './commands.ts';
import { GUARDED_TEXT } from './copy-guard.ts';
import { type LabelSteps, useLabelSteps } from './label-steps.ts';
import { LabelChoice } from './LabelChoice.tsx';
import { LabelMarking } from './LabelMarking.tsx';
import { logProblem } from './log.ts';
import { messages } from './messages.ts';
import type { LabelQuestion, LabelStep, LabelView } from './policy.ts';
import { exceedsPortionTextLimit, PORTION_TEXT_LIMIT, textOfSelection, type WriteResult } from './portions.ts';

// A new portion, which the editor's menus may have asked for, typed in the
// form or, where the panel protects selected content, taken from it; or a
// change of a portion, starting from its text.
export type PortionFormPurpose =
  | { kind: 'insertion'; requested: boolean; hint: string; protection: ProtectionOffer }
  | { kind: 'change'; text: string; onCancel: () => void };

export interface PortionFormProps {
  // The choice of the portion's label.
  steps: LabelSteps;
  purpose: PortionFormPurpose;
  onSubmit: (label: LabelView, text: string) => Promise<WriteResult>;
}

// Protected text is typed here, never in the document body: text typed in the
// body has already reached the co-editing server in clear.
export function PortionForm({ steps, purpose, onSubmit }: PortionFormProps): JSX.Element {
  const [text, setText] = useState(purpose.kind === 'change' ? purpose.text : '');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { label, withdrawals } = steps;
  const tooLong = exceedsPortionTextLimit(text);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const focused = purpose.kind === 'change' || purpose.requested;

  // What was typed at a label the person may no longer read is erased, and
  // the form says why.
  useEffect(() => {
    if (withdrawals > 0 && text !== '') {
      setText('');
      setFailure(messages.typedTextErased);
    }
  }, [withdrawals]);

  useEffect(() => {
    if (focused) {
      textArea.current?.scrollIntoView({ block: 'nearest' });
      textArea.current?.focus();
    }
  }, [focused]);

  const submit = async (event: Event): Promise<boolean> => {
    event.preventDefault();
    if (label === null || text.trim() === '' || tooLong) {
      return false;
    }
    setBusy(true);
    setFailure(null);
    const result = await onSubmit(label, text).catch((error: unknown): WriteResult => {
      logProblem(purpose.kind === 'change' ? 'Changing a portion' : 'Inserting a portion', error);
      return { status: 'not-written' };
    });
    setBusy(false);
    setFailure(writeFailureOf(purpose.kind, result));
    if (result.status === 'written' && purpose.kind === 'insertion') {
      setText('');
    }
    return result.status === 'written';
  };

  return (
    <>
      <form class="portion-form" onSubmit={submit}>
        {purpose.kind === 'insertion' && purpose.requested && (
          <p class="hint" data-testid="insertion-requested">
            {purpose.hint}
          </p>
        )}
        <LabelChoice title={messages.labelLegend} steps={steps} />
        <label class="field">
          <span>{messages.portionText}</span>
          <textarea
            ref={textArea}
            rows={4}
            value={text}
            onInput={(event) => {
              setText(event.currentTarget.value);
            }}
            {...GUARDED_TEXT}
          />
        </label>
        {tooLong && (
          <p class="error" data-testid="text-too-long">
            {messages.textTooLong(PORTION_TEXT_LIMIT)}
          </p>
        )}
        <div class="form-actions">
          <button type="submit" disabled={busy || label === null || text.trim() === '' || tooLong}>
            {purpose.kind === 'change' ? messages.saveChangeButton : messages.insertButton}
          </button>
          {purpose.kind === 'change' && (
            <button type="button" disabled={busy} onClick={purpose.onCancel}>
              {messages.cancelButton}
            </button>
          )}
        </div>
        {failure !== null && (
          <p class="error" data-testid={purpose.kind === 'change' ? 'change-failure' : 'insertion-failure'}>
            {failure}
          </p>
        )}
      </form>
      {purpose.kind === 'insertion' && <SelectionProtection label={label} {...purpose.protection} />}
    </>
  );
}

export interface PortionChangeFormProps {
  question: LabelQuestion;
  firstStep: LabelStep;
  text: string;
  onSubmit: PortionFormProps['onSubmit'];
  onCancel: () => void;
}

// The change of a portion, which starts from its label and its text.
export function PortionChangeForm({ question, firstStep, text, onSubmit, onCancel }: PortionChangeFormProps): JSX.Element {
  const steps = useLabelSteps(question, firstStep);
  return <PortionForm steps={steps} purpose={{ kind: 'change', text, onCancel }} onSubmit={onSubmit} />;
}

export interface PortionDeletionFormProps {
  onConfirm: () => Promise<WriteResult>;
  onCancel: () => void;
}

// A deletion waits for its author's confirmation, under the portion's lock.
// The form closes with the lock, whatever the outcome, and the panel says next
// to the portion why a deletion failed; but while the author types in a cell
// of a workbook, the form stays, under the lock, and says why.
export function PortionDeletionForm({ onConfirm, onCancel }: PortionDeletionFormProps): JSX.Element {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const form = useShownForm<HTMLFormElement>(true);

  const confirm = async (event: Event): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setFailure(null);
    const result = await onConfirm().catch((error: unknown): WriteResult => {
      logProblem('Deleting a portion', error);
      return { status: 'not-written' };
    });
    if (result.status === 'cell-being-edited') {
      setBusy(false);
      setFailure(writeFailureOf('deletion', result));
    }
  };

  return (
    <form ref={form} class="portion-form" data-testid="deletion-confirmation" onSubmit={confirm}>
      <p>{messages.deletionQuestion}</p>
      <div class="form-actions">
        <button type="submit" disabled={busy}>
          {messages.confirmDeletionButton}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          {messages.cancelButton}
        </button>
      </div>
      {failure !== null && (
        <p class="error" data-testid="deletion-failure">
          {failure}
        </p>
      )}
    </form>
  );
}

// What the panel offers to protect selected content: how it reads the
// selection and protects it, how many times the editor's context menu or the
// warning of a copy in clear asked for it, the label the latest request fixes
// for it, null when it leaves the choice to the author, and the labels that a
// request may fix, those of the copies that the person may give.
export interface ProtectionOffer {
  requests: number;
  requestedLabelCode: string | null;
  givableLabels: readonly LabelView[];
  onRead: () => Promise<SelectionReading | null>;
  onProtect: (label: LabelView, content: SelectedContent) => Promise<WriteResult>;
}

interface SelectionProtectionProps extends ProtectionOffer {
  // The label chosen in the form above, null until its choices form one.
  label: LabelView | null;
}

// Content already in the document becomes a portion once its author has seen
// it, with the warning that it went through the Document Server in clear,
// and confirmed. The panel reads the selection when the author asks, in the
// panel, in the editor's context menu or from the warning of a copy in clear,
// and protects what it read where the document must still hold it. The label
// is the one picked in the form above, except for a protection that the
// warning of a copy started, which is made under the label of the portion
// copied, with no other to choose.
function SelectionProtection({ label, requests, requestedLabelCode, givableLabels, onRead, onProtect }: SelectionProtectionProps): JSX.Element {
  const [content, setContent] = useState<SelectedContent | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The label that the protection under way is fixed to, null while it is the
  // author's own, under the label picked in the form. It is the protection's,
  // not the form's: the author's pick for a portion they type, or for a
  // protection they start later, is not what a warning chose for a copy.
  const [fixedCode, setFixedCode] = useState<string | null>(null);
  const protectionLabel = fixedCode === null ? label : (givableLabels.find((candidate) => candidate.code === fixedCode) ?? null);
  // Requests made before the form showed are not the author's latest wish.
  const handledRequests = useRef(requests);
  const confirmation = useShownForm<HTMLFormElement>(content);
  // Whatever stops a protection that a request started says so where the
  // author looks: the warning that asked for it sits at the panel's top.
  const failureShown = useShownForm<HTMLParagraphElement>(failure);

  // The selection's content shows for confirmation, or why the panel refuses
  // it; a selection that cannot be read shows as unreadable.
  const read = (): void => {
    setBusy(true);
    setFailure(null);
    setContent(null);
    const show = async (): Promise<void> => {
      const reading = await onRead();
      setBusy(false);
      if (reading === null) {
        setFailure(messages.selectionUnreadable);
      } else if (reading.status === 'refused') {
        setFailure(refusalOf(reading.reason));
      } else {
        setContent(reading.content);
      }
    };
    show().catch((error: unknown) => {
      logProblem('Reading the selection', error);
      setBusy(false);
      setFailure(messages.selectionUnreadable);
    });
  };

  // A warning fixes the label of the protection it starts; the author's own
  // request leaves it to the form.
  const start = (fixed: string | null): void => {
    setFixedCode(fixed);
    read();
  };

  // A fixed label belongs to the protection that ends, not to the next one.
  const end = (): void => {
    setContent(null);
    setFixedCode(null);
  };

  useEffect(() => {
    if (requests > handledRequests.current) {
      handledRequests.current = requests;
      start(requestedLabelCode);
    }
  }, [requests]);

  const confirm = async (event: Event): Promise<void> => {
    event.preventDefault();
    if (content === null || protectionLabel === null) {
      return;
    }
    setBusy(true);
    setFailure(null);
    const result = await onProtect(protectionLabel, content).catch((error: unknown): WriteResult => {
      logProblem('Protecting the selection', error);
      return { status: 'not-written' };
    });
    setBusy(false);
    setFailure(writeFailureOf('protection', result));
    // The content the author confirmed became the portion, or is no longer
    // what they confirmed.
    if (result.status === 'written' || result.status === 'selection-changed') {
      end();
    }
  };

  return (
    <div class="selection-protection">
      <div class="form-actions">
        <button
          type="button"
          disabled={busy || content !== null}
          onClick={() => {
            start(null);
          }}
        >
          {messages.protectSelectionButton}
        </button>
      </div>
      {content !== null && (
        <form ref={confirmation} class="portion-form" data-testid="protection-confirmation" onSubmit={confirm}>
          <p>{fixedCode === null ? messages.protectionQuestion : messages.protectionQuestionAtLabel}</p>
          {protectionLabel !== null && (
            <p class="portion-marking" data-testid="protection-label">
              <LabelMarking marking={protectionLabel.marking} testId="protection-label-marking" />
            </p>
          )}
          <p class="warning" data-testid="protection-warning">
            {messages.protectionWarning}
          </p>
          <pre class="protection-preview" data-testid="protection-preview">
            {textOfSelection(content)}
          </pre>
          {protectionLabel === null && <p class="hint">{fixedCode === null ? messages.protectionLabelMissing : messages.protectionLabelUnavailable}</p>}
          <div class="form-actions">
            <button type="submit" disabled={busy || protectionLabel === null}>
              {messages.protectSelectionButton}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                end();
                setFailure(null);
              }}
            >
              {messages.cancelButton}
            </button>
          </div>
        </form>
      )}
      {failure !== null && (
        <p ref={failureShown} class="error" data-testid="protection-failure">
          {failure}
        </p>
      )}
    </div>
  );
}

function refusalOf(reason: SelectionRefusal): string {
  switch (reason) {
    case 'cell-being-edited':
      return messages.cellBeingEdited;
    case 'several-areas':
      return messages.selectionHasSeveralAreas;
    case 'too-large':
      return messages.selectionTooLarge(PORTION_TEXT_LIMIT);
    case 'merge-portion-or-table':
      return messages.selectionHoldsMergePortionOrTable;
    case 'commented-cells':
      return messages.cellsHoldComment;
    case 'formula':
      return messages.selectionHoldsFormula;
    case 'empty-cells':
      return messages.cellsEmpty;
    case 'outside-body':
      return messages.selectionOutsideBody;
    case 'table':
      return messages.selectionHoldsTable;
    case 'drawing':
      return messages.selectionHoldsDrawing;
    case 'content-control':
      return messages.selectionHoldsContentControl;
    case 'commented-paragraphs':
      return messages.paragraphsHoldComment;
    case 'noted-paragraphs':
      return messages.paragraphsHoldNote;
    case 'empty-paragraphs':
      return messages.paragraphsEmpty;
  }
}

// A confirmation shows below the forms and the list, often beyond the panel's
// bottom: it scrolls into view whenever what it confirms changes. So does what
// tells why a protection failed.
function useShownForm<Shown extends HTMLElement>(confirmed: unknown): RefObject<Shown> {
  const shown = useRef<Shown>(null);
  useEffect(() => {
    shown.current?.scrollIntoView({ block: 'nearest' });
  }, [confirmed]);
  return shown;
}

// What went wrong with an insertion, a protection of selected content, a
// change or a deletion, null when it was written. A deletion encrypts nothing.
export function writeFailureOf(kind: WriteKind, result: WriteResult): string | null {
  switch (result.status) {
    case 'written':
      return null;
    case 'not-encrypted':
      return WRITE_FAILURES[kind].notEncrypted(result.reason);
    case 'changed-meanwhile':
      return messages.portionChangedMeanwhile;
    case 'cells-occupied':
      return messages.cellsOccupied;
    case 'selection-changed':
      return messages.selectionChanged;
    case 'cell-being-edited':
      return messages.cellBeingEdited;
    case 'not-written':
      return WRITE_FAILURES[kind].notWritten;
  }
}

type WriteKind = 'insertion' | 'protection' | 'change' | 'deletion';

const WRITE_FAILURES: Record<WriteKind, { notEncrypted: (reason: string) => string; notWritten: string }> = {
  insertion: { notEncrypted: messages.encryptionFailed, notWritten: messages.insertionFailed },
  protection: { notEncrypted: messages.protectionEncryptionFailed, notWritten: messages.protectionFailed },
  change: { notEncrypted: messages.changeEncryptionFailed, notWritten: messages.changeFailed },
  deletion: { notEncrypted: messages.changeEncryptionFailed, notWritten: messages.deletionFailed },
};
