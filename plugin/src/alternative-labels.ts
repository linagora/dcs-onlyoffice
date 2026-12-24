import type { PluginInfo } from './onlyoffice.ts';
import { type KnownLabels, labelOfCode, type ShownLabel } from './readings.ts';

// The alternative labels that the stored file of the document holds under
// the policy that governs its place, each with the originator label it was
// generated from (ADR 0026), which the host names in the plugin's options.
export interface GoverningAlternatives {
  policy: string;
  labels: { from: string; code: string }[];
}

// The alternative labels, and the labels that their codes designate under
// the policy that governs the place, as far as the policy service has said.
export interface PlaceLabels {
  alternatives: GoverningAlternatives | null;
  labels: KnownLabels;
}

// The label a reader of the document's place sees for a label of the
// document: the label itself, under the policy that governs the place; or
// else the alternative label the stored file holds for it under that policy,
// which stands for it while it stays the label it was generated from, until
// the next save gives the new one its own; or else the label itself.
export function shownCodeOf(code: string, alternatives: GoverningAlternatives | null): string {
  if (alternatives === null || policyOfCode(code) === alternatives.policy) {
    return code;
  }
  return alternatives.labels.find(({ from }) => from === code)?.code ?? code;
}

// A label shown with its marking, as a reader of the place sees it: the
// warning that goes with it stays, and a label that is not shown, as a
// refused one, stays as it is.
export function shownInPlace(shown: ShownLabel, place: PlaceLabels): ShownLabel {
  if (shown.label === null) {
    return shown;
  }
  const code = shownCodeOf(shown.label.code, place.alternatives);
  return code === shown.label.code ? shown : { ...labelOfCode(place.labels, code), warning: shown.warning };
}

// The alternative labels the host names, null for none.
export function governingAlternativesOf(info: PluginInfo): GoverningAlternatives | null {
  const options: unknown = info.options;
  return readGoverningAlternatives(typeof options === 'object' && options !== null && 'governingAlternatives' in options ? options.governingAlternatives : null);
}

// The alternative labels a value names, as the portal writes them; null for
// none, or for a value that names none.
export function readGoverningAlternatives(named: unknown): GoverningAlternatives | null {
  if (typeof named !== 'object' || named === null || !('policy' in named) || typeof named.policy !== 'string' || !('labels' in named) || !Array.isArray(named.labels)) {
    return null;
  }
  // SAFETY: Array.isArray found an array; its elements are read as unknown.
  const labels = (named.labels as unknown[]).flatMap((label) =>
    typeof label === 'object' && label !== null && 'from' in label && typeof label.from === 'string' && 'code' in label && typeof label.code === 'string'
      ? [{ from: label.from, code: label.code }]
      : [],
  );
  return { policy: named.policy, labels };
}

// The policies the document is released under, which the host names.
export function releasesOf(info: PluginInfo): string[] {
  const options: unknown = info.options;
  const named: unknown = typeof options === 'object' && options !== null && 'releases' in options ? options.releases : null;
  return Array.isArray(named) ? named.filter((policy): policy is string => typeof policy === 'string') : [];
}

// The policy a label code names, before its first colon.
function policyOfCode(code: string): string | null {
  return /^([^:]+):/.exec(code)?.[1] ?? null;
}
