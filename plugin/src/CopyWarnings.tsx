import type { JSX } from 'preact';
import type { CopyInClear } from './copies.ts';
import { messages } from './messages.ts';

// A copy in clear, with the marking of the portion it copies and the code of
// the label that marking stands for.
export interface CopyWarning {
  copy: CopyInClear;
  marking: string;
  labelCode: string;
}

export interface CopyWarningsProps {
  warnings: readonly CopyWarning[];
  onShow: (copy: CopyInClear) => void;
  // Protects the paragraph that holds a copy; null where the panel cannot
  // protect anything, for a reader who cannot edit the document.
  onProtect: ((warning: CopyWarning) => void) | null;
}

// One warning for each copy in clear of a portion's text that the document's
// own content holds, which names the portion's marking and offers to select
// the paragraph that holds the copy and, when the paragraph would pass the
// checks of the protection of existing content, to protect it. A warning goes
// once its copy is removed or protected.
export function CopyWarnings({ warnings, onShow, onProtect }: CopyWarningsProps): JSX.Element {
  return (
    <>
      {warnings.map((warning) => {
        const { copy, marking } = warning;
        return (
          <div key={`${copy.portionId}:${copy.paragraphId}`} class="warning copy-in-clear" data-testid="copy-in-clear">
            <p role="status" data-testid="copy-in-clear-message">
              {messages.copyInClear(marking)}
            </p>
            <div class="copy-actions">
              <button
                type="button"
                onClick={() => {
                  onShow(copy);
                }}
              >
                {messages.showCopyButton}
              </button>
              {onProtect !== null && copy.protectable && (
                <button
                  type="button"
                  onClick={() => {
                    onProtect(warning);
                  }}
                >
                  {messages.protectCopyButton}
                </button>
              )}
            </div>
          </div>
        );
      })}
    </>
  );
}
