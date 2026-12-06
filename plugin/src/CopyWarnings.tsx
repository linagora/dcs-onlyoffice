import type { JSX } from 'preact';
import type { CopyInClear } from './copies.ts';
import { messages } from './messages.ts';

// A copy in clear, with the marking of the portion it copies.
export interface CopyWarning {
  copy: CopyInClear;
  marking: string;
}

export interface CopyWarningsProps {
  warnings: readonly CopyWarning[];
  onShow: (copy: CopyInClear) => void;
}

// One warning for each copy in clear of a portion's text that the document's
// own content holds, which names the portion's marking and offers to select
// the paragraph that holds the copy. A warning goes once its copy is removed.
export function CopyWarnings({ warnings, onShow }: CopyWarningsProps): JSX.Element {
  return (
    <>
      {warnings.map(({ copy, marking }) => (
        <div key={`${copy.portionId}:${copy.paragraphId}`} class="warning copy-in-clear" data-testid="copy-in-clear">
          <p role="status" data-testid="copy-in-clear-message">
            {messages.copyInClear(marking)}
          </p>
          <button
            type="button"
            onClick={() => {
              onShow(copy);
            }}
          >
            {messages.showCopyButton}
          </button>
        </div>
      ))}
    </>
  );
}
