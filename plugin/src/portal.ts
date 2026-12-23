import type { PluginInfo } from './onlyoffice.ts';

// The stored document the editor shows, which the host names in the plugin's
// options.
export function documentIdOf(info: PluginInfo): string | null {
  const options = info.options;
  return typeof options === 'object' && options !== null && 'documentId' in options && typeof options.documentId === 'string'
    ? options.documentId
    : null;
}

// The mission whose space the document belongs to, which the host names in
// the plugin's options; null for a document outside any mission.
export function missionOf(info: PluginInfo): string | null {
  const options = info.options;
  return typeof options === 'object' && options !== null && 'mission' in options && typeof options.mission === 'string' ? options.mission : null;
}

// The policy whose labels the panel works with, which the host names in the
// plugin's options: the one that governs the mission of an open mission's
// space, or else that of the document's base label; null for the one that
// governs outside missions (ADR 0025).
export function policyOf(info: PluginInfo): string | null {
  const options = info.options;
  return typeof options === 'object' && options !== null && 'policy' in options && typeof options.policy === 'string' ? options.policy : null;
}

// The public address of a stored portion's portion page, on the portal the
// panel runs on, which names the document and the portion only.
export function portionPageAddress(documentId: string, portionId: string): string {
  return `${window.location.origin}/documents/${encodeURIComponent(documentId)}/portions/${encodeURIComponent(portionId)}`;
}

// Tells the portal about a base label change the panel made: the portal logs
// it with the signed-in person and saves the document at once, since it
// checks who opens a document against the stored label.
export async function reportBaseLabelChange(documentId: string, before: string | null, after: string): Promise<void> {
  await postReport(documentId, 'base-label', { before, after });
}

// A portion's label and version, before or after a change.
export interface PortionState {
  label: string;
  version: number | null;
}

// Tells the portal about a change of a portion the panel made, which the
// portal logs with the signed-in person. The report never holds the text.
export async function reportPortionChange(documentId: string, portionId: string, before: PortionState, after: PortionState): Promise<void> {
  await postReport(documentId, 'portion-change', { portion: portionId, before, after });
}

// Tells the portal about a portion the panel deleted, which the portal logs
// with the signed-in person and the portion's last label and version.
export async function reportPortionDeletion(documentId: string, portionId: string, before: PortionState): Promise<void> {
  await postReport(documentId, 'portion-deletion', { portion: portionId, before });
}

// Tells the portal about content already in the document that the panel
// protected as a new portion, which the portal logs with the signed-in person
// and the portion's label. The report never holds the content.
export async function reportExistingContentProtection(documentId: string, portionId: string, after: PortionState): Promise<void> {
  await postReport(documentId, 'existing-content-protection', { portion: portionId, after });
}

// Where a copy in clear stands, as the editor names it: a paragraph of a text
// document by the editor's identifier for it, or a row of a workbook's sheet by
// the position of the sheet and the row's number, both counted from 1 and
// divided by a colon, such as 1:12. Neither holds any text: a sheet's name is
// one, which its author chose, and is never sent.
export type CopyPlace = { paragraph: string } | { row: string };

// Tells the portal about a copy in clear that the panel found: the portion
// whose text a paragraph or a row of the document holds, the code of the label
// the panel shows for it, and where the copy stands, which the portal logs
// with the signed-in person. The report never holds the text.
export async function reportCopyInClear(documentId: string, portionId: string, labelCode: string, place: CopyPlace): Promise<void> {
  await postReport(documentId, 'copy-in-clear', { portion: portionId, label: labelCode, ...place });
}

// What the panel tells the portal's page around a workbook's editor: the
// marking of the document label, which the page shows as its screen marking.
export interface ScreenMarkingMessage {
  type: 'dcs-screen-marking';
  marking: { text: string; color: string | null };
}

// Sends the page a marking, by a message that only a top window on the
// portal's origin, the panel's own, receives.
export function sendScreenMarking(marking: ScreenMarkingMessage['marking']): void {
  window.top?.postMessage({ type: 'dcs-screen-marking', marking } satisfies ScreenMarkingMessage, window.location.origin);
}

async function postReport(documentId: string, report: string, body: object): Promise<void> {
  const response = await fetch(`/documents/${encodeURIComponent(documentId)}/${report}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`The portal answered ${response.status}`);
  }
}
