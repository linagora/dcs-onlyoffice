import type { JSX } from 'preact';
import { render } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { IdPrefix } from './ids.ts';
import { field } from './json.ts';
import labelChoiceStyle from './label-choice.css?inline';
import { useLabelSteps } from './label-steps.ts';
import { LabelChoice } from './LabelChoice.tsx';
import { LabelMarking } from './LabelMarking.tsx';
import { describeError, logProblem } from './log.ts';
import { messages } from './messages.ts';
import { isLabelView, type LabelQuestion, type LabelView } from './policy.ts';
import type { SealedCopyReading } from './sealed-copies.ts';

// The upload forms of the portal's home page, the one for documents outside
// any mission and one in each mission's space. As soon as a file is chosen,
// the portal reads the label it carries (ADR 0024): the form says which, or
// why the file cannot be uploaded there, before anything else. The person
// keeps that label or builds another step by step, with the panel's form and
// its styles, from the policy service's answers; a file that carries no label
// gets one chosen explicitly, nothing chosen in advance. A sealed copy (.tdf),
// which the portal never sees, opens here at once, in the person's browser,
// with the platform's key service, which decides on their clearance; the form
// sends the file inside as any upload, with the document label bound to the
// copy (ADR 0011). The portal checks the label again at the upload.

const COPY_NAME = /\.tdf$/i;
const MEBIBYTE = 1024 * 1024;
// A sealed copy is a little larger than the file it seals: one larger than an
// upload may be by more than this holds a file the portal would refuse.
const COPY_OVERHEAD_BYTES = MEBIBYTE;
const LABEL_ROUTE = '/documents/upload/label';

// What the portal's page gives the script for an upload form: the form, its
// file field, the mission whose space it uploads into, null outside any
// mission, the OpenTDF platform that delivers a sealed copy's key, and the
// largest file the portal takes.
interface UploadFormSettings {
  form: HTMLFormElement;
  fileInput: HTMLInputElement;
  mission: string | null;
  opentdfUrl: string;
  limitMegabytes: number;
}

// The file inside an opened sealed copy, and the document label bound to the
// copy.
interface OpenedCopy {
  file: File;
  label: string;
}

// What is known of the chosen file: nothing yet; a sealed copy being opened,
// or a file whose label is being read; why it cannot be uploaded; a copy
// whose bound label the label authority did not sign, which the person
// decides on; or the label the file carries, null for none, under the policy
// that the label to give it belongs to.
type ChosenFile =
  | { status: 'none' }
  | { status: 'opening' }
  | { status: 'reading' }
  | { status: 'refused'; reason: string }
  | { status: 'unsigned'; marking: string; proceed: () => void }
  | { status: 'read'; policy: string; label: LabelView | null; copy: OpenedCopy | null };

type ReadFile = Extract<ChosenFile, { status: 'read' }>;

type ShowChosenFile = (chosen: ChosenFile) => void;

// The file inside a sealed copy that the browser opened, with the marking of
// the label bound to the copy when the label authority did not sign it; or
// why the file cannot be uploaded.
type CopyOpening = { status: 'opened'; copy: OpenedCopy; unsignedMarking: string | null } | { status: 'refused'; reason: string };

function UploadLabel({ settings }: { settings: UploadFormSettings }): JSX.Element {
  const [chosen, setChosen] = useState<ChosenFile>({ status: 'none' });
  // How many times a file was chosen: the base label of each starts afresh,
  // and the reading of a file that ends after the person chose another is
  // dropped.
  const [fileChoices, setFileChoices] = useState(0);
  const lastFileChoice = useRef(0);

  // From the first render on, so that a file chosen as soon as the page
  // shows is read too, as is one that the form already holds.
  useLayoutEffect(() => {
    const onChange = (): void => {
      lastFileChoice.current += 1;
      const choice = lastFileChoice.current;
      setFileChoices(choice);
      const file = settings.fileInput.files?.[0];
      if (file === undefined) {
        setChosen({ status: 'none' });
        return;
      }
      const show: ShowChosenFile = (next) => {
        if (choice === lastFileChoice.current) {
          setChosen(next);
        }
      };
      readChosenFile(settings, file, show).catch((error: unknown) => {
        logProblem('Reading a file chosen for an upload', error);
        show({ status: 'refused', reason: messages.fileLabelUnread(describeError(error)) });
      });
    };
    settings.fileInput.addEventListener('change', onChange);
    if (settings.fileInput.files?.[0] !== undefined) {
      onChange();
    }
    return () => {
      settings.fileInput.removeEventListener('change', onChange);
    };
  }, [settings]);

  return (
    <>
      <UploadStatus chosen={chosen} />
      <BaseLabel key={fileChoices} settings={settings} read={chosen.status === 'read' ? chosen : null} />
    </>
  );
}

// The base label of the file chosen, once the portal has read the label it
// carries: that label, kept unless the person builds another, or one they
// build for a file that carries none; and the button that uploads it.
function BaseLabel({ settings, read }: { settings: UploadFormSettings; read: ReadFile | null }): JSX.Element {
  // Whether the person builds another base label than the one the file
  // carries.
  const [changing, setChanging] = useState(false);
  const carried = read?.label ?? null;
  const building = read !== null && (carried === null || changing);
  const question: LabelQuestion | null = read !== null && building ? { policy: read.policy, mission: settings.mission, role: 'upload', current: carried?.code ?? null } : null;
  const steps = useLabelSteps(question);
  // An empty base label keeps the one the file carries.
  const base = building ? (steps.label?.code ?? null) : read === null ? null : '';
  const copy = read?.copy ?? null;

  // The form sends the file inside a sealed copy in the place of the copy;
  // it is not sent before its base label is known.
  const latest = useRef({ ready: false, copy });
  latest.current = { ready: base !== null, copy };
  useEffect(() => {
    const onSubmit = (event: SubmitEvent): void => {
      const { ready, copy: opened } = latest.current;
      if (!ready) {
        event.preventDefault();
        return;
      }
      if (opened !== null) {
        const transfer = new DataTransfer();
        transfer.items.add(opened.file);
        settings.fileInput.files = transfer.files;
      }
    };
    settings.form.addEventListener('submit', onSubmit);
    return () => {
      settings.form.removeEventListener('submit', onSubmit);
    };
  }, [settings]);

  return (
    <>
      {carried !== null && !changing && (
        <>
          <span class="caption">{messages.labelFileCarries}</span>
          <p class="marking">
            <LabelMarking marking={carried.marking} testId="carried-label" />
          </p>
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
        </>
      )}
      {read !== null && carried === null && (
        <p class="hint" data-testid="no-carried-label">
          {messages.fileCarriesNoLabel}
        </p>
      )}
      {question !== null && <LabelChoice title={messages.baseLabel} steps={steps} />}
      {question !== null && steps.step !== null && steps.step.classifications.length === 0 && (
        <p class="hint" data-testid="no-label-allowed">
          {messages.clearanceAllowsNoLabel}
        </p>
      )}
      {carried !== null && changing && (
        <div class="form-actions">
          <button
            type="button"
            onClick={() => {
              setChanging(false);
            }}
          >
            {messages.keepCarriedLabelButton}
          </button>
        </div>
      )}
      <input type="hidden" name="base" value={base ?? ''} />
      {copy !== null && <input type="hidden" name="sealedCopyLabel" value={copy.label} />}
      <button type="submit" disabled={base === null}>
        {messages.uploadButton}
      </button>
    </>
  );
}

// What the form says of the file chosen while it is opened or read, or why
// it cannot be uploaded.
function UploadStatus({ chosen }: { chosen: ChosenFile }): JSX.Element {
  const [state, text] = statusOf(chosen);
  return (
    <p class="upload-status" data-testid="upload-status" role="status" data-state={state ?? undefined}>
      {text}
      {chosen.status === 'unsigned' && (
        <>
          {' '}
          <UnsignedCopyButton proceed={chosen.proceed} />
        </>
      )}
    </p>
  );
}

function statusOf(chosen: ChosenFile): [state: 'working' | 'refused' | 'warning' | null, text: string] {
  switch (chosen.status) {
    case 'opening':
      return ['working', messages.openingCopy];
    case 'reading':
      return ['working', messages.readingFileLabel];
    case 'refused':
      return ['refused', chosen.reason];
    case 'unsigned':
      return ['warning', messages.copyUnsigned(chosen.marking)];
    case 'none':
    case 'read':
      return [null, ''];
  }
}

// The person decides to go on with a copy whose bound label the label
// authority did not sign.
function UnsignedCopyButton({ proceed }: { proceed: () => void }): JSX.Element {
  const [pressed, setPressed] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    button.current?.focus();
  }, []);
  return (
    <button
      ref={button}
      type="button"
      disabled={pressed}
      onClick={() => {
        setPressed(true);
        proceed();
      }}
    >
      {messages.continueAnywayButton}
    </button>
  );
}

// Opens a sealed copy, then has the portal read the label of the file it
// holds; any other file is read at once. Each step shows as it comes.
async function readChosenFile(settings: UploadFormSettings, file: File, show: ShowChosenFile): Promise<void> {
  if (!COPY_NAME.test(file.name)) {
    await readLabel(settings, file, null, show);
    return;
  }
  const { limitMegabytes } = settings;
  if (Number.isFinite(limitMegabytes) && file.size > limitMegabytes * MEBIBYTE + COPY_OVERHEAD_BYTES) {
    show({ status: 'refused', reason: messages.copyTooLarge(limitMegabytes) });
    return;
  }
  show({ status: 'opening' });
  const opening = await openCopy(file, settings.opentdfUrl).catch((error: unknown): CopyOpening => {
    logProblem('Opening a sealed copy', error);
    return { status: 'refused', reason: messages.copyNotUploaded(describeError(error)) };
  });
  if (opening.status === 'refused') {
    show(opening);
    return;
  }
  const { copy, unsignedMarking } = opening;
  if (unsignedMarking === null) {
    await readLabel(settings, copy.file, copy, show);
    return;
  }
  show({
    status: 'unsigned',
    marking: unsignedMarking,
    proceed: () => {
      readLabel(settings, copy.file, copy, show).catch((error: unknown) => {
        logProblem('Reading the label of an uploaded file', error);
      });
    },
  });
}

// Has the portal read the label of a file, the one inside a sealed copy
// included; the reading shows as it comes.
async function readLabel(settings: UploadFormSettings, file: File, copy: OpenedCopy | null, show: ShowChosenFile): Promise<void> {
  show({ status: 'reading' });
  show(
    await labelOfFile(settings, file, copy).catch((error: unknown): ChosenFile => {
      logProblem('Reading the label of an uploaded file', error);
      return { status: 'refused', reason: messages.fileLabelUnread(describeError(error)) };
    }),
  );
}

// Opens a sealed copy with the key that the platform's key service delivers
// for the person's clearance.
async function openCopy(copyFile: File, opentdfUrl: string): Promise<CopyOpening> {
  const { openSealedCopy } = await import('./open-sealed-copy.ts');
  const reading = await openSealedCopy(new Uint8Array(await copyFile.arrayBuffer()), opentdfUrl);
  if (reading.status !== 'opened') {
    return { status: 'refused', reason: refusalOf(reading) };
  }
  // A file has a name: the one a copy named only by its extension has is a
  // placeholder. An export names a copy after its document's file name, then
  // adds its extension.
  const file = new File([reading.file], copyFile.name.replace(COPY_NAME, '') || 'document');
  return { status: 'opened', copy: { file, label: reading.label.code }, unsignedMarking: reading.labelSigned ? null : reading.label.marking.text };
}

// What the portal reads of the file: the label it carries, or why the file
// cannot be uploaded there, in its words.
async function labelOfFile(settings: UploadFormSettings, file: File, copy: OpenedCopy | null): Promise<ChosenFile> {
  const sent = new FormData();
  if (settings.mission !== null) {
    sent.append('mission', settings.mission);
  }
  if (copy !== null) {
    sent.append('sealedCopyLabel', copy.label);
  }
  sent.append('file', file);
  const response = await fetch(LABEL_ROUTE, { method: 'POST', body: sent, credentials: 'same-origin' });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = field(body, 'error');
    return { status: 'refused', reason: typeof error === 'string' ? error : messages.fileLabelUnread(`${response.status}`) };
  }
  const policy = field(body, 'policy');
  const label = field(body, 'label');
  if (typeof policy !== 'string' || (label !== null && !isLabelView(label))) {
    throw new Error('Unexpected answer on the label of the file');
  }
  return { status: 'read', policy, label, copy };
}

// Why a copy that did not open is not uploaded.
function refusalOf(reading: Exclude<SealedCopyReading, { status: 'opened' }>): string {
  switch (reading.status) {
    case 'denied':
      return messages.copyAccessRefused;
    case 'mislabelled':
      return messages.copyMislabelled;
    case 'failed':
      return messages.copyNotUploaded(reading.reason);
  }
}

function settingsOf(form: HTMLFormElement): UploadFormSettings {
  const fileInput = form.querySelector<HTMLInputElement>('input[type="file"]');
  const mission = form.querySelector<HTMLInputElement>('input[type="hidden"][name="mission"]')?.value ?? null;
  const opentdfUrl = form.dataset.opentdf ?? null;
  if (fileInput === null || opentdfUrl === null) {
    throw new Error('The upload script needs upload forms with a file field and the OpenTDF platform');
  }
  return { form, fileInput, mission, opentdfUrl, limitMegabytes: Number(form.dataset.limitMegabytes) };
}

const forms = [...document.querySelectorAll<HTMLFormElement>('form.upload')];
if (forms.length === 0) {
  throw new Error('The upload script needs the upload forms of the home page');
}
const style = document.createElement('style');
style.textContent = labelChoiceStyle;
document.head.append(style);
// Each form is a render root of its own, whose identifiers get a prefix of
// their own.
for (const [index, form] of forms.entries()) {
  const root = form.querySelector<HTMLElement>('.upload-label');
  if (root === null) {
    throw new Error('The upload script needs a place for the base label in each upload form');
  }
  render(
    <IdPrefix.Provider value={`upload-${index}-`}>
      <UploadLabel settings={settingsOf(form)} />
    </IdPrefix.Provider>,
    root,
  );
}
