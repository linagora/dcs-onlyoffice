// The labels of the demo policy outside any mission's space, which hold no
// Context value (deploy/spif/demo-fr.spif.xml, version 2, and ADR 0022), by
// code and French marking, in the order the panel and the upload form offer
// them: NON PROTÉGÉ, DIFFUSION RESTREINTE alone, with SPÉCIAL FRANCE, then
// released to each set of nations, fewest first. Releasable To is arc 2 of
// the policy, its nations OTAN, FRA, GBR, DEU and ITA lacvs 1 to 5.

export interface DemoLabel {
  code: string;
  marking: string;
}

export const OUTSIDE_MISSIONS: readonly DemoLabel[] = [
  { code: 'DEMO-FR:1', marking: 'NON PROTÉGÉ' },
  { code: 'DEMO-FR:2', marking: 'DIFFUSION RESTREINTE' },
  { code: 'DEMO-FR:2/1.1', marking: 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE' },
  { code: 'DEMO-FR:2/2.1', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN' },
  { code: 'DEMO-FR:2/2.2', marking: 'DIFFUSION RESTREINTE – DIFFUSION FRA' },
  { code: 'DEMO-FR:2/2.3', marking: 'DIFFUSION RESTREINTE – DIFFUSION GBR' },
  { code: 'DEMO-FR:2/2.4', marking: 'DIFFUSION RESTREINTE – DIFFUSION DEU' },
  { code: 'DEMO-FR:2/2.5', marking: 'DIFFUSION RESTREINTE – DIFFUSION ITA' },
  { code: 'DEMO-FR:2/2.1+2', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN, FRA' },
  { code: 'DEMO-FR:2/2.1+3', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN, GBR' },
  { code: 'DEMO-FR:2/2.1+4', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN, DEU' },
  { code: 'DEMO-FR:2/2.1+5', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN, ITA' },
  { code: 'DEMO-FR:2/2.2+3', marking: 'DIFFUSION RESTREINTE – DIFFUSION FRA, GBR' },
  { code: 'DEMO-FR:2/2.2+4', marking: 'DIFFUSION RESTREINTE – DIFFUSION FRA, DEU' },
  { code: 'DEMO-FR:2/2.2+5', marking: 'DIFFUSION RESTREINTE – DIFFUSION FRA, ITA' },
  { code: 'DEMO-FR:2/2.3+4', marking: 'DIFFUSION RESTREINTE – DIFFUSION GBR, DEU' },
  { code: 'DEMO-FR:2/2.3+5', marking: 'DIFFUSION RESTREINTE – DIFFUSION GBR, ITA' },
  { code: 'DEMO-FR:2/2.4+5', marking: 'DIFFUSION RESTREINTE – DIFFUSION DEU, ITA' },
  { code: 'DEMO-FR:2/2.1+2+3', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN, FRA, GBR' },
  { code: 'DEMO-FR:2/2.1+2+4', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN, FRA, DEU' },
  { code: 'DEMO-FR:2/2.1+2+5', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN, FRA, ITA' },
  { code: 'DEMO-FR:2/2.1+3+4', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN, GBR, DEU' },
  { code: 'DEMO-FR:2/2.1+3+5', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN, GBR, ITA' },
  { code: 'DEMO-FR:2/2.1+4+5', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN, DEU, ITA' },
  { code: 'DEMO-FR:2/2.2+3+4', marking: 'DIFFUSION RESTREINTE – DIFFUSION FRA, GBR, DEU' },
  { code: 'DEMO-FR:2/2.2+3+5', marking: 'DIFFUSION RESTREINTE – DIFFUSION FRA, GBR, ITA' },
  { code: 'DEMO-FR:2/2.2+4+5', marking: 'DIFFUSION RESTREINTE – DIFFUSION FRA, DEU, ITA' },
  { code: 'DEMO-FR:2/2.3+4+5', marking: 'DIFFUSION RESTREINTE – DIFFUSION GBR, DEU, ITA' },
  { code: 'DEMO-FR:2/2.1+2+3+4', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN, FRA, GBR, DEU' },
  { code: 'DEMO-FR:2/2.1+2+3+5', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN, FRA, GBR, ITA' },
  { code: 'DEMO-FR:2/2.1+2+4+5', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN, FRA, DEU, ITA' },
  { code: 'DEMO-FR:2/2.1+3+4+5', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN, GBR, DEU, ITA' },
  { code: 'DEMO-FR:2/2.2+3+4+5', marking: 'DIFFUSION RESTREINTE – DIFFUSION FRA, GBR, DEU, ITA' },
  { code: 'DEMO-FR:2/2.1+2+3+4+5', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN, FRA, GBR, DEU, ITA' },
];

// Alice's clearance, on DIFFUSION RESTREINTE with SPÉCIAL FRANCE, NATO and
// FRA, allows them all but those released to GBR, DEU or ITA only.
export const ALICE_OUTSIDE_MISSIONS = without(OUTSIDE_MISSIONS, [
  'DEMO-FR:2/2.3',
  'DEMO-FR:2/2.4',
  'DEMO-FR:2/2.5',
  'DEMO-FR:2/2.3+4',
  'DEMO-FR:2/2.3+5',
  'DEMO-FR:2/2.4+5',
  'DEMO-FR:2/2.3+4+5',
]);

// Bob's, on DIFFUSION RESTREINTE with NATO and GBR, allows them all but
// SPÉCIAL FRANCE and those released to FRA, DEU or ITA only.
export const BOB_OUTSIDE_MISSIONS = without(OUTSIDE_MISSIONS, [
  'DEMO-FR:2/1.1',
  'DEMO-FR:2/2.2',
  'DEMO-FR:2/2.4',
  'DEMO-FR:2/2.5',
  'DEMO-FR:2/2.2+4',
  'DEMO-FR:2/2.2+5',
  'DEMO-FR:2/2.4+5',
  'DEMO-FR:2/2.2+4+5',
]);

export function markingsOf(labels: readonly DemoLabel[]): string[] {
  return labels.map((label) => label.marking);
}

export function codesOf(labels: readonly DemoLabel[]): string[] {
  return labels.map((label) => label.code);
}

// The labels but those of the codes given, each of which must be one of them.
function without(labels: readonly DemoLabel[], codes: readonly string[]): DemoLabel[] {
  for (const code of codes) {
    if (!labels.some((label) => label.code === code)) {
      throw new Error(`No label ${code} to leave out`);
    }
  }
  return labels.filter((label) => !codes.includes(label.code));
}
