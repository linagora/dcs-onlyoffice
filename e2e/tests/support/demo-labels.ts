// Labels of the demo policy outside any mission's space, which hold no
// Context value (deploy/spif/demo-fr.spif.xml and ADR 0022), by code and
// French marking: those of its version 2, which listed them, in the order of
// that list, NON PROTÉGÉ, DIFFUSION RESTREINTE alone, with SPÉCIAL FRANCE,
// then released to each set of the nations OTAN, FRA, GBR, DEU and ITA,
// fewest first; then a few releases to the nations that version 3 added,
// with which its labels are too many to list. Releasable To is arc 2 of the
// policy, its values OTAN and the nations FRA to USA lacvs 1 to 11.

export interface DemoLabel {
  code: string;
  marking: string;
}

// The values of Releasable To, as the panel shows them, in the order of the
// policy.
export const RELEASABLE_TO = ['OTAN', 'FRA', 'GBR', 'DEU', 'ITA', 'ESP', 'POL', 'NLD', 'BEL', 'CAN', 'USA'];

const OUTSIDE_MISSIONS: readonly DemoLabel[] = [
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
  { code: 'DEMO-FR:2/2.6', marking: 'DIFFUSION RESTREINTE – DIFFUSION ESP' },
  { code: 'DEMO-FR:2/2.11', marking: 'DIFFUSION RESTREINTE – DIFFUSION USA' },
  { code: 'DEMO-FR:2/2.1+11', marking: 'DIFFUSION RESTREINTE – DIFFUSION OTAN, USA' },
  { code: 'DEMO-FR:2/2.2+6', marking: 'DIFFUSION RESTREINTE – DIFFUSION FRA, ESP' },
  { code: 'DEMO-FR:2/2.3+7+8+9+10', marking: 'DIFFUSION RESTREINTE – DIFFUSION GBR, POL, NLD, BEL, CAN' },
];

// Alice's clearance, on DIFFUSION RESTREINTE with SPÉCIAL FRANCE, NATO and
// FRA, allows them all but those released to none of NATO and FRA.
export const ALICE_OUTSIDE_MISSIONS = without(OUTSIDE_MISSIONS, [
  'DEMO-FR:2/2.3',
  'DEMO-FR:2/2.4',
  'DEMO-FR:2/2.5',
  'DEMO-FR:2/2.3+4',
  'DEMO-FR:2/2.3+5',
  'DEMO-FR:2/2.4+5',
  'DEMO-FR:2/2.3+4+5',
  'DEMO-FR:2/2.6',
  'DEMO-FR:2/2.11',
  'DEMO-FR:2/2.3+7+8+9+10',
]);

// Bob's, on DIFFUSION RESTREINTE with NATO and GBR, allows them all but
// SPÉCIAL FRANCE and those released to none of NATO and GBR.
export const BOB_OUTSIDE_MISSIONS = without(OUTSIDE_MISSIONS, [
  'DEMO-FR:2/1.1',
  'DEMO-FR:2/2.2',
  'DEMO-FR:2/2.4',
  'DEMO-FR:2/2.5',
  'DEMO-FR:2/2.2+4',
  'DEMO-FR:2/2.2+5',
  'DEMO-FR:2/2.4+5',
  'DEMO-FR:2/2.2+4+5',
  'DEMO-FR:2/2.6',
  'DEMO-FR:2/2.11',
  'DEMO-FR:2/2.2+6',
]);

// Their codes, whoever reads them.
export const OUTSIDE_MISSION_CODES: readonly string[] = codesOf(OUTSIDE_MISSIONS);

// Every label of the alliance's policy (deploy/spif/demo-alliance.spif.xml),
// whose labels DEMO-FR says how to read (ADR 0025), by code and French
// marking: ALLIANCE UNCLASSIFIED, then ALLIANCE RESTRICTED alone, with EYES
// ONLY (Special Handling, arc 1), released to the alliance (Releasable To,
// arc 2), and with both.
export const ALLIANCE_LABELS = {
  unclassified: { code: 'DEMO-ALLIANCE:1', marking: 'ALLIANCE SANS CLASSIFICATION' },
  restricted: { code: 'DEMO-ALLIANCE:2', marking: 'ALLIANCE DIFFUSION RESTREINTE' },
  eyesOnly: { code: 'DEMO-ALLIANCE:2/1.1', marking: 'ALLIANCE DIFFUSION RESTREINTE – EYES ONLY' },
  releasable: { code: 'DEMO-ALLIANCE:2/2.1', marking: 'ALLIANCE DIFFUSION RESTREINTE – DIFFUSION ALLIANCE' },
  releasableEyesOnly: { code: 'DEMO-ALLIANCE:2/1.1/2.1', marking: 'ALLIANCE DIFFUSION RESTREINTE – EYES ONLY – DIFFUSION ALLIANCE' },
} as const satisfies Record<string, DemoLabel>;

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
