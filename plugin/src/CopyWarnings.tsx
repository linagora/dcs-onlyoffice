import type { JSX } from 'preact';
import type { CopyInClear } from './copies.ts';
import { messages } from './messages.ts';

// A copy in clear, with the marking of the portion it copies, the code of the
// label that marking stands for, and whether the warning offers to protect the
// paragraph or the cells that hold the copy.
export interface CopyWarning {
  copy: CopyInClear;
  marking: string;
  labelCode: string;
  protectOffered: boolean;
}

export interface CopyWarningsProps {
  warnings: readonly CopyWarning[];
  // Whether the copies stand in the rows of a workbook, not in the paragraphs
  // of a text document.
  inCells: boolean;
  onShow: (copy: CopyInClear) => void;
  onProtect: (warning: CopyWarning) => void;
}

// One warning for each copy in clear of a portion's text that the document's
// own content holds, which names the portion's marking and offers to select
// the paragraph or the cells that hold the copy and, when the protection of
// existing content would take them under the portion's label, to protect
// them. A warning goes once its copy is removed or protected.
export function CopyWarnings({ warnings, inCells, onShow, onProtect }: CopyWarningsProps): JSX.Element {
  return (
    <>
      {warnings.map((warning) => {
        const { copy, marking } = warning;
        return (
          <div key={`${copy.portionId}:${copy.paragraphId}`} class="warning copy-in-clear" data-testid="copy-in-clear">
            <p role="status" data-testid="copy-in-clear-message">
              {inCells ? messages.copyInClearInCells(marking) : messages.copyInClear(marking)}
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
              {warning.protectOffered && (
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
