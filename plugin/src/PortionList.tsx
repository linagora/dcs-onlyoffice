import type { JSX } from 'preact';
import { type PlaceLabels, shownInPlace } from './alternative-labels.ts';
import { GUARDED_TEXT } from './copy-guard.ts';
import type { PortionEditKind, PortionEditRequest } from './hooks.ts';
import { LabelMarking } from './LabelMarking.tsx';
import { messages } from './messages.ts';
import type { Marking } from './policy.ts';
import type { StoredPortion } from './portions.ts';
import { type KnownLabels, labelsAgree, type PortionReading, shownLabelOf } from './readings.ts';

export interface PortionListProps {
  portions: StoredPortion[];
  // By portion id; a portion not read yet is being decrypted.
  readings: ReadonlyMap<string, PortionReading>;
  labels: KnownLabels;
  // The alternative labels a portion's label is shown as in the document's
  // place; a change or a deletion still starts from its own label.
  place: PlaceLabels;
  activePortionId: string | null;
  onSelect: (portion: StoredPortion) => void;
  // What to say next to a portion, by portion id: who is changing it, or why
  // a change of it failed.
  notices: ReadonlyMap<string, string>;
  // Portions whose lock someone else holds.
  lockedByOthers: ReadonlySet<string>;
  // Offered on the portions their reader opened; null when no change nor
  // deletion can start, in the read-only editor or while another goes on.
  onEditRequest: ((request: PortionEditRequest, kind: PortionEditKind) => void) | null;
  // The form of the portion being changed or deleted, shown in its place.
  editForm: { portionId: string; form: JSX.Element } | null;
}

export function PortionList({
  portions,
  readings,
  labels,
  place,
  activePortionId,
  onSelect,
  notices,
  lockedByOthers,
  onEditRequest,
  editForm,
}: PortionListProps): JSX.Element {
  return (
    <section class="portions" aria-labelledby="portions-title">
      <h2 id="portions-title">{messages.portionsTitle}</h2>
      {portions.length === 0 ? (
        <p class="muted">{messages.noPortion}</p>
      ) : (
        <ul class="portion-list">
          {portions.map((portion) => {
            const reading = readings.get(portion.id) ?? null;
            const shown = shownLabelOf(portion, reading, labels);
            // The marking shows the label as the place reads it; an edit
            // starts from the portion's own label (ADR 0026).
            const inPlace = shownInPlace(shown, place);
            const label = shown.label;
            const notice = notices.get(portion.id) ?? null;
            const opened = reading?.status === 'opened' ? reading : null;
            const editing = editForm !== null && editForm.portionId === portion.id;
            // A portion whose label in clear differs from its bound label keeps
            // its warning until its labels agree again. A binding that the
            // label authority did not sign only warns: a change seals the
            // portion again, under its signature.
            const editable =
              onEditRequest !== null && opened !== null && label !== null && labelsAgree(portion, opened) && !lockedByOthers.has(portion.id);
            return (
              <li
                key={portion.id}
                class="portion-item"
                data-testid="portion-item"
                data-portion-id={portion.id}
                aria-current={portion.id === activePortionId ? 'true' : undefined}
              >
                <button
                  type="button"
                  class="portion-select"
                  data-testid="portion-select"
                  onClick={() => {
                    onSelect(portion);
                  }}
                >
                  <PortionMarking marking={inPlace.marking} />
                  <PortionBody reading={reading} labelWarning={inPlace.warning} />
                </button>
                {notice !== null && (
                  <p class="portion-notice warning" data-testid="portion-status">
                    {notice}
                  </p>
                )}
                {editing && editForm.form}
                {!editing && editable && (
                  <div class="portion-actions">
                    <button
                      type="button"
                      onClick={() => {
                        onEditRequest({ portion, label, text: opened.text }, 'change');
                      }}
                    >
                      {messages.changeButton}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onEditRequest({ portion, label, text: opened.text }, 'deletion');
                      }}
                    >
                      {messages.deleteButton}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// A portion's marking, with its colour when it has one.
export function PortionMarking({ marking }: { marking: Marking }): JSX.Element {
  return (
    <span class="portion-marking">
      <LabelMarking marking={marking} testId="portion-marking" />
    </span>
  );
}

export function PortionBody({ reading, labelWarning }: { reading: PortionReading | null; labelWarning: string | null }): JSX.Element {
  if (reading === null) {
    return <Notice>{messages.decrypting}</Notice>;
  }
  switch (reading.status) {
    case 'opened':
      return (
        <>
          {labelWarning === null ? null : <Notice warning>{labelWarning}</Notice>}
          <PortionText text={reading.text} />
        </>
      );
    case 'denied':
      return <Notice>{messages.accessDenied}</Notice>;
    case 'mislabelled':
      return <Notice warning>{messages.mislabelled}</Notice>;
    case 'failed':
      return <Notice warning>{messages.couldNotDecrypt(reading.reason)}</Notice>;
    case 'unencrypted':
      return (
        <>
          <Notice warning>{messages.notEncrypted}</Notice>
          {reading.text === null ? <Notice>{messages.portionTextUnavailable}</Notice> : <PortionText text={reading.text} />}
        </>
      );
    case 'unavailable':
      return <Notice>{messages.portionTextUnavailable}</Notice>;
  }
}

function PortionText({ text }: { text: string }): JSX.Element {
  return (
    <span class="portion-text" data-testid="portion-text" {...GUARDED_TEXT}>
      {text}
    </span>
  );
}

export function Notice({ warning = false, children }: { warning?: boolean; children: string }): JSX.Element {
  return (
    <span class={warning ? 'portion-notice warning' : 'portion-notice muted'} data-testid="portion-notice">
      {children}
    </span>
  );
}
