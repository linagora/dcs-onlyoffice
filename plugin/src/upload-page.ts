import { describeError, logProblem } from './log.ts';
import { messages } from './messages.ts';
import type { SealedCopyReading } from './sealed-copies.ts';

// The upload forms of the portal's home page, the one for documents outside
// any mission and one in each mission's space, take a sealed copy (.tdf),
// which the portal never sees: this script opens it in the person's browser,
// with the platform's key service, which decides on their clearance, and has
// the form send the file inside as any upload, with the document label bound
// to the copy (ADR 0011). Any other file goes as the form sends it, and the
// portal answers the refusals of a file, a label or a clearance.

const COPY_NAME = /\.tdf$/i;
const MEBIBYTE = 1024 * 1024;
// A sealed copy is a little larger than the file it seals: one larger than an
// upload may be by more than this holds a file the portal would refuse.
const COPY_OVERHEAD_BYTES = MEBIBYTE;
// The form field that carries the document label bound to a copy, which only
// an upload that came in a sealed copy has.
const COPY_LABEL_FIELD = 'sealedCopyLabel';

type State = 'working' | 'refused' | 'warning';

// What the portal's page gives the script for an upload form: the form, with
// the line that says what happens to a copy, the OpenTDF platform that
// delivers its key and the largest file the portal takes.
interface UploadForm {
  form: HTMLFormElement;
  fileInput: HTMLInputElement;
  submitButton: HTMLButtonElement;
  statusLine: HTMLElement;
  opentdfUrl: string;
  limitMegabytes: number;
}

function uploadFormOf(form: HTMLFormElement): UploadForm {
  const fileInput = form.querySelector<HTMLInputElement>('input[type="file"]');
  const submitButton = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  const statusLine = form.querySelector<HTMLElement>('.upload-status');
  const opentdfUrl = form.dataset.opentdf ?? null;
  if (fileInput === null || submitButton === null || statusLine === null || opentdfUrl === null) {
    throw new Error('The upload script needs upload forms with their status line and the OpenTDF platform');
  }
  return { form, fileInput, submitButton, statusLine, opentdfUrl, limitMegabytes: Number(form.dataset.limitMegabytes) };
}

const forms = [...document.querySelectorAll<HTMLFormElement>('form.upload')];
if (forms.length === 0) {
  throw new Error('The upload script needs the upload forms of the home page');
}
for (const form of forms) {
  takeSealedCopies(uploadFormOf(form));
}

// Has an upload form take sealed copies.
function takeSealedCopies({ form, fileInput, submitButton, statusLine, opentdfUrl, limitMegabytes }: UploadForm): void {
  let copyLabelField: HTMLInputElement | null = null;
  // Set while the script submits the form itself, with the file inside a copy
  // in the place of the copy.
  let sending = false;
  // Counts the files chosen, so that the reading of a copy that ends after the
  // person chose another file is dropped.
  let choice = 0;

  form.addEventListener('submit', (event) => {
    const chosen = fileInput.files?.[0];
    if (sending || chosen === undefined || !COPY_NAME.test(chosen.name)) {
      return;
    }
    event.preventDefault();
    uploadCopy(chosen).catch(fail);
  });

  fileInput.addEventListener('change', () => {
    choice += 1;
    forgetCopy();
  });

  async function uploadCopy(copy: File): Promise<void> {
    forgetCopy();
    if (Number.isFinite(limitMegabytes) && copy.size > limitMegabytes * MEBIBYTE + COPY_OVERHEAD_BYTES) {
      show('refused', messages.copyTooLarge(limitMegabytes));
      return;
    }
    choice += 1;
    const choiceAtStart = choice;
    submitButton.disabled = true;
    show('working', messages.openingCopy);
    const { openSealedCopy } = await import('./open-sealed-copy.ts');
    const reading = await openSealedCopy(new Uint8Array(await copy.arrayBuffer()), opentdfUrl);
    if (choiceAtStart !== choice) {
      return;
    }
    submitButton.disabled = false;
    const refusal = refusalOf(reading);
    if (refusal !== null) {
      show('refused', refusal);
    } else if (reading.status === 'opened') {
      const { file, label, labelSigned } = reading;
      const send = (): void => {
        try {
          sendFile(copy.name, file, label.code);
        } catch (error: unknown) {
          fail(error);
        }
      };
      if (labelSigned) {
        send();
      } else {
        warn(messages.copyUnsigned(label.marking.text), send);
      }
    }
  }

  // Has the form carry the file inside the copy, named as the copy without
  // its extension (an export names a copy after its document's file name,
  // then adds it), and the document label bound to the copy. A file has a
  // name: the one a copy named only by its extension has is a placeholder.
  function sendFile(copyName: string, file: Uint8Array<ArrayBuffer>, label: string): void {
    const transfer = new DataTransfer();
    transfer.items.add(new File([file], copyName.replace(COPY_NAME, '') || 'document'));
    fileInput.files = transfer.files;
    if (copyLabelField === null) {
      copyLabelField = document.createElement('input');
      copyLabelField.type = 'hidden';
      copyLabelField.name = COPY_LABEL_FIELD;
      form.append(copyLabelField);
    }
    copyLabelField.value = label;
    sending = true;
    try {
      form.requestSubmit();
    } finally {
      sending = false;
    }
  }

  // What the person has to know before the upload goes on: they decide.
  function warn(text: string, proceed: () => void): void {
    show('warning', text);
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = messages.uploadAnywayButton;
    button.addEventListener('click', () => {
      button.disabled = true;
      proceed();
    });
    statusLine.append(' ', button);
    button.focus();
  }

  function fail(error: unknown): void {
    logProblem('Uploading a sealed copy', error);
    submitButton.disabled = false;
    show('refused', messages.copyNotUploaded(describeError(error)));
  }

  function show(state: State, text: string): void {
    statusLine.replaceChildren(text);
    statusLine.dataset.state = state;
  }

  // Drops what a copy brought: the field that names its label, and what the
  // status line said about it.
  function forgetCopy(): void {
    copyLabelField?.remove();
    copyLabelField = null;
    statusLine.replaceChildren();
    delete statusLine.dataset.state;
    submitButton.disabled = false;
  }
}

// Why the copy is not uploaded, null when it opened.
function refusalOf(reading: SealedCopyReading): string | null {
  switch (reading.status) {
    case 'opened':
      return null;
    case 'denied':
      return messages.copyAccessRefused;
    case 'mislabelled':
      return messages.copyMislabelled;
    case 'failed':
      return messages.copyNotUploaded(reading.reason);
  }
}
