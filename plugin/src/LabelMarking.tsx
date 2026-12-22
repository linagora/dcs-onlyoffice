import type { JSX } from 'preact';
import type { Marking } from './policy.ts';

// A label's marking after its colour, when it has one.
export function LabelMarking({ marking, testId }: { marking: Marking; testId: string }): JSX.Element {
  return (
    <>
      {marking.color !== null && <span class="label-swatch" style={{ backgroundColor: marking.color }} />}
      <span data-testid={testId}>{marking.text}</span>
    </>
  );
}
