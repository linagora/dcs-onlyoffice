// The labels of the demo policy outside any mission's space, which hold no
// Context value (deploy/spif/demo-fr.spif.xml, version 2, and ADR 0022), by
// their French markings, in the order the panel and the upload form offer
// them: NON PROTÉGÉ, DIFFUSION RESTREINTE alone, with SPÉCIAL FRANCE, then
// released to each set of nations, fewest first.

const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';

const RELEASES = [
  ['OTAN'],
  ['FRA'],
  ['GBR'],
  ['DEU'],
  ['ITA'],
  ['OTAN', 'FRA'],
  ['OTAN', 'GBR'],
  ['OTAN', 'DEU'],
  ['OTAN', 'ITA'],
  ['FRA', 'GBR'],
  ['FRA', 'DEU'],
  ['FRA', 'ITA'],
  ['GBR', 'DEU'],
  ['GBR', 'ITA'],
  ['DEU', 'ITA'],
  ['OTAN', 'FRA', 'GBR'],
  ['OTAN', 'FRA', 'DEU'],
  ['OTAN', 'FRA', 'ITA'],
  ['OTAN', 'GBR', 'DEU'],
  ['OTAN', 'GBR', 'ITA'],
  ['OTAN', 'DEU', 'ITA'],
  ['FRA', 'GBR', 'DEU'],
  ['FRA', 'GBR', 'ITA'],
  ['FRA', 'DEU', 'ITA'],
  ['GBR', 'DEU', 'ITA'],
  ['OTAN', 'FRA', 'GBR', 'DEU'],
  ['OTAN', 'FRA', 'GBR', 'ITA'],
  ['OTAN', 'FRA', 'DEU', 'ITA'],
  ['OTAN', 'GBR', 'DEU', 'ITA'],
  ['FRA', 'GBR', 'DEU', 'ITA'],
  ['OTAN', 'FRA', 'GBR', 'DEU', 'ITA'],
];

function released(nations: string[]): string {
  return `DIFFUSION RESTREINTE – DIFFUSION ${nations.join(', ')}`;
}

export const OUTSIDE_MISSIONS_MARKINGS = ['NON PROTÉGÉ', 'DIFFUSION RESTREINTE', SPECIAL_FRANCE, ...RELEASES.map(released)];

// Those that a clearance on DIFFUSION RESTREINTE allows, which holds the
// nations given, and SPÉCIAL FRANCE or not: a label released to none of its
// nations is left out.
export function markingsAllowedTo(nations: string[], specialFrance: boolean): string[] {
  return [
    'NON PROTÉGÉ',
    'DIFFUSION RESTREINTE',
    ...(specialFrance ? [SPECIAL_FRANCE] : []),
    ...RELEASES.filter((release) => release.some((nation) => nations.includes(nation))).map(released),
  ];
}
