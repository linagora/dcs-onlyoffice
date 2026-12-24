import type { JSX } from 'preact';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { type PlaceLabels, readGoverningAlternatives, shownInPlace } from './alternative-labels.ts';
import { useCopyGuard } from './copy-guard.ts';
import { EnvelopeClient } from './envelopes.ts';
import { field } from './json.ts';
import { describeError } from './log.ts';
import { messages } from './messages.ts';
import { fetchLabelDecisions, policyService } from './policy.ts';
import { Notice, PortionBody, PortionMarking } from './PortionList.tsx';
import { type StoredPortion, storedPortionOf } from './portions.ts';
import { type KnownLabels, type PortionReading, PortionReader, shownLabelOf } from './readings.ts';

// One protected portion of a stored document, read outside the editor on its
// portion page. The portal took the access decision on the document, and
// hands over the portion as it stores it; the envelope opens here, in the
// reader's browser, as in the panel, and OpenTDF decides on the portion. The
// page has no timer: a reader retries a failure by reloading it.

type PortionView =
  | { status: 'reading' }
  | { status: 'gone' }
  | { status: 'failed'; reason: string }
  | { status: 'read'; portion: StoredPortion; reading: PortionReading; labels: KnownLabels; place: PlaceLabels };

// What the portal's page gives the script: the portion, the OpenTDF platform
// that delivers its key, and whether the page refuses to copy the portion's
// text out.
interface PortionPageSettings {
  documentId: string;
  portionId: string;
  opentdfUrl: string;
  copyGuard: boolean;
}

async function readPortion({ documentId, portionId, opentdfUrl }: PortionPageSettings): Promise<PortionView> {
  const response = await fetch(`/documents/${encodeURIComponent(documentId)}/portions/${encodeURIComponent(portionId)}/part`, {
    credentials: 'same-origin',
  });
  if (response.status === 404) {
    return { status: 'gone' };
  }
  if (!response.ok) {
    return { status: 'failed', reason: `${response.status}` };
  }
  const body: unknown = await response.json();
  const placeholderLabelCode = field(body, 'placeholderLabelCode');
  const part = field(body, 'part');
  if (typeof placeholderLabelCode !== 'string' || (part !== null && typeof part !== 'string')) {
    return { status: 'failed', reason: 'unexpected portion answer' };
  }
  const portion = storedPortionOf(portionId, placeholderLabelCode, part);
  // The portion's label shows as the alternative label the stored file holds
  // under the policy that governs the document's place, if any (ADR 0026).
  const alternatives = readGoverningAlternatives(field(body, 'governingAlternatives'));
  const alternativeCodes = alternatives?.labels.map(({ code }) => code) ?? [];
  const reader = new PortionReader(new EnvelopeClient(opentdfUrl), policyService);
  const [[clearLabel, ...alternativeDecisions], reading] = await Promise.all([fetchLabelDecisions([portion.labelCode, ...alternativeCodes]), reader.read(portion)]);
  const place = { alternatives, labels: new Map(alternativeCodes.map((code, index) => [code, alternativeDecisions[index]?.label ?? null])) };
  return { status: 'read', portion, reading, labels: new Map([[portion.labelCode, clearLabel?.label ?? null]]), place };
}

function PortionPage({ settings }: { settings: PortionPageSettings }): JSX.Element {
  const [view, setView] = useState<PortionView>({ status: 'reading' });
  const copyRefused = useCopyGuard(settings.copyGuard);
  useEffect(() => {
    const show = async (): Promise<void> => {
      setView(await readPortion(settings));
    };
    show().catch((error: unknown) => {
      setView({ status: 'failed', reason: describeError(error) });
    });
  }, [settings]);
  return (
    <>
      <PortionContent view={view} />
      {copyRefused && (
        <span class="portion-notice warning" role="status" data-testid="copy-blocked">
          {messages.copyBlocked}
        </span>
      )}
    </>
  );
}

function PortionContent({ view }: { view: PortionView }): JSX.Element {
  switch (view.status) {
    case 'reading':
      return (
        <span class="portion-notice muted" data-testid="portion-reading">
          {messages.decrypting}
        </span>
      );
    case 'gone':
      return <Notice>{messages.portionNoLongerStored}</Notice>;
    case 'failed':
      return (
        <>
          <Notice warning>{messages.portionPartFailed(view.reason)}</Notice>
          <ReloadHint />
        </>
      );
    case 'read': {
      const shown = shownInPlace(shownLabelOf(view.portion, view.reading, view.labels), view.place);
      return (
        <>
          <PortionMarking marking={shown.marking} />
          <PortionBody reading={view.reading} labelWarning={shown.warning} />
          {view.reading.status === 'failed' && view.reading.retry && <ReloadHint />}
        </>
      );
    }
  }
}

function ReloadHint(): JSX.Element {
  return <span class="portion-notice muted">{messages.reloadToRetry}</span>;
}

const root = document.getElementById('portion');
const { document: documentId, portion: portionId, opentdf: opentdfUrl, copyGuard } = root?.dataset ?? {};
if (root === null || documentId === undefined || portionId === undefined || opentdfUrl === undefined) {
  throw new Error('The portion page needs a #portion element that names its document, its portion and the OpenTDF platform');
}
// As in the panel, only an explicit no turns the guard off.
render(<PortionPage settings={{ documentId, portionId, opentdfUrl, copyGuard: copyGuard !== 'false' }} />, root);
