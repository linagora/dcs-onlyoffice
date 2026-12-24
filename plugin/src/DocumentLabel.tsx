import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { WriteOutcome } from './commands.ts';
import { useLabelSteps } from './label-steps.ts';
import { LabelChoice } from './LabelChoice.tsx';
import { LabelMarking } from './LabelMarking.tsx';
import { logProblem } from './log.ts';
import { messages } from './messages.ts';
import { type LabelQuestion, type Marking, UNKNOWN_MARKING } from './policy.ts';

// What a new base label came to: a base label that someone else changed since
// its author started choosing is not written over.
export type BaseLabelOutcome = WriteOutcome | 'changed-meanwhile';

export interface DocumentLabelProps {
  // The marking of the base label in force, null until it is known.
  baseMarking: Marking | null;
  // The marking of the document label, null until it is known.
  documentMarking: Marking | null;
  // The policies the document is released under (ADR 0026), which the panel
  // lists: a release is made from the portal's document list.
  releases: readonly string[];
  // What a new base label is chosen for; null while none can be, as in the
  // read-only editor.
  question: LabelQuestion | null;
  onBaseLabelChange: (before: string | null, after: string) => Promise<BaseLabelOutcome>;
}

// The base label covers the document's unprotected content; the document
// label follows from it and from the portions' labels. A new base label is
// chosen step by step, and written once, when its author saves it.
export function DocumentLabel({ baseMarking, documentMarking, releases, question, onBaseLabelChange }: DocumentLabelProps): JSX.Element {
  const [changing, setChanging] = useState(false);
  return (
    <section class="document-label" aria-labelledby="document-label-title">
      <h2 id="document-label-title">{messages.documentLabelTitle}</h2>
      <p class="marking">
        <LabelMarking marking={documentMarking ?? UNKNOWN_MARKING} testId="document-label-marking" />
      </p>
      {releases.length > 0 && (
        <>
          <span class="caption">{messages.releasedUnder}</span>
          <ul class="releases" data-testid="releases">
            {releases.map((policy) => (
              <li key={policy}>{policy}</li>
            ))}
          </ul>
        </>
      )}
      {question !== null && (
        <>
          <span class="caption">{messages.baseLabel}</span>
          <p class="marking">
            <LabelMarking marking={baseMarking ?? UNKNOWN_MARKING} testId="base-label-marking" />
          </p>
          {changing ? (
            <BaseLabelForm
              question={question}
              onSave={onBaseLabelChange}
              onClose={() => {
                setChanging(false);
              }}
            />
          ) : (
            <div class="form-actions">
              <button
                type="button"
                onClick={() => {
                  setChanging(true);
                }}
              >
                {messages.changeBaseLabelButton}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

interface BaseLabelFormProps {
  question: LabelQuestion;
  onSave: DocumentLabelProps['onBaseLabelChange'];
  onClose: () => void;
}

// The choice of a new base label, from the one in force. The author may give
// one that their own clearance does not allow, since raising it is open to
// anyone: the form then says what they lose.
function BaseLabelForm({ question, onSave, onClose }: BaseLabelFormProps): JSX.Element {
  const steps = useLabelSteps(question);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { label, step } = steps;
  const unchanged = label !== null && label.code === question.current;

  // The choices start again from a base label that someone else gave the
  // document meanwhile; the one that this form writes closes it.
  const from = useRef(question.current);
  useEffect(() => {
    if (from.current !== question.current) {
      from.current = question.current;
      if (!busy) {
        setFailure(messages.baseLabelChangedMeanwhile);
      }
    }
  }, [question.current]);

  const save = async (event: Event): Promise<void> => {
    event.preventDefault();
    if (label === null || unchanged) {
      return;
    }
    setBusy(true);
    setFailure(null);
    const outcome = await onSave(question.current, label.code).catch((error: unknown): BaseLabelOutcome => {
      logProblem('Changing the base label', error);
      return 'not-written';
    });
    if (outcome === 'written') {
      onClose();
    } else {
      setBusy(false);
      setFailure(failureOf(outcome));
    }
  };

  return (
    <form class="portion-form" data-testid="base-label-form" onSubmit={save}>
      <LabelChoice title={messages.newBaseLabel} steps={steps} />
      {label !== null && step?.readable === false && (
        <p class="warning" role="status" data-testid="base-label-closes-document">
          {messages.baseLabelClosesDocument}
        </p>
      )}
      <div class="form-actions">
        <button type="submit" disabled={busy || label === null || unchanged}>
          {messages.saveBaseLabelButton}
        </button>
        <button type="button" disabled={busy} onClick={onClose}>
          {messages.cancelButton}
        </button>
      </div>
      {failure !== null && (
        <p class="error" data-testid="base-label-failure">
          {failure}
        </p>
      )}
    </form>
  );
}

function failureOf(outcome: Exclude<BaseLabelOutcome, 'written'>): string {
  switch (outcome) {
    case 'cell-being-edited':
      return messages.cellBeingEdited;
    case 'changed-meanwhile':
      return messages.baseLabelChangedMeanwhile;
    default:
      return messages.baseLabelFailed;
  }
}
