import type { PortalConfig } from './config.ts';
import { DOCUMENT_FORMATS, type DocumentFormat, type StoredDocument } from './documents.ts';
import { signOnlyofficeToken } from './onlyoffice.ts';

export interface EditorUser {
  id: string;
  name: string;
}

export interface EditorConfig {
  document: {
    fileType: DocumentFormat;
    key: string;
    title: string;
    url: string;
    permissions: { edit: boolean; download: boolean };
  };
  // The text editor for a text document, the spreadsheet editor for a
  // workbook.
  documentType: 'word' | 'cell';
  editorConfig: {
    callbackUrl: string;
    lang: EditorLanguage;
    mode: 'edit' | 'view';
    user: EditorUser;
    coEditing: { mode: 'fast'; change: boolean };
    plugins: { autostart: string[]; pluginsData: string[]; options: Record<string, PluginOptions> };
  };
}

// What the labelling plugin reads from the editor: the OpenTDF platform whose
// KAS address goes into every envelope, the stored document, whose base
// label changes it reports to the portal, and whether the panel and its
// bubble refuse to copy a protected portion's text out and the panel looks
// for copies in clear of it; the mission whose space the document belongs
// to, null for none, whose label choices the panel offers; and the policy
// whose labels the panel works with, that of the open mission, or else that
// of the document's base label, null for the one that governs outside
// missions (ADR 0025).
export interface PluginOptions {
  opentdfUrl: string;
  documentId: string;
  copyGuard: boolean;
  mission: string | null;
  policy: string | null;
  // The policies the document is released under, which the panel lists, and
  // the alternative labels its stored file holds under the policy that
  // governs its place, each with the originator label it stands for, which
  // the panel shows instead while that label stays the document's; null
  // when it holds none (ADR 0026).
  releases: readonly string[];
  governingAlternatives: { policy: string; labels: { from: string; code: string }[] } | null;
}

// What the panel shows of a document's releases.
export type ReleaseOptions = Pick<PluginOptions, 'releases' | 'governingAlternatives'>;

export interface EditorPlugin {
  guid: string;
  configUrl: string;
  // ONLYOFFICE 9.4 crashes when it adds a right-panel plugin to the viewer,
  // whose right menu does not exist; read-only sessions load a left panel.
  viewConfigUrl: string;
}

export interface SignedEditorConfig extends EditorConfig {
  token: string;
}

export type EditorMode = 'edit' | 'view';

// Languages the labelling plugin speaks (plugin/src/messages.ts); the editor
// itself knows more.
export type EditorLanguage = 'en' | 'fr';

export const EDITOR_LANGUAGES: readonly EditorLanguage[] = ['en', 'fr'];

export function isEditorLanguage(value: unknown): value is EditorLanguage {
  const languages: readonly unknown[] = EDITOR_LANGUAGES;
  return languages.includes(value);
}

// The routes the Document Server calls, on the Compose network: the reverse
// proxy refuses /internal/.
export const INTERNAL_DOCUMENTS_PATH = '/internal/documents';

export function internalDocumentUrl(config: PortalConfig, documentId: string, route: 'content' | 'callback'): string {
  return `${config.portalInternalUrl}${INTERNAL_DOCUMENTS_PATH}/${documentId}/${route}`;
}

export function buildEditorConfig(
  document: StoredDocument,
  user: EditorUser,
  plugin: EditorPlugin,
  mode: EditorMode,
  language: EditorLanguage,
  config: PortalConfig,
  policy: string | null,
  releases: ReleaseOptions,
): EditorConfig {
  return {
    document: {
      fileType: document.format,
      key: document.key,
      title: document.fileName,
      url: internalDocumentUrl(config, document.id, 'content'),
      // A stored document leaves through the portal's Download link only:
      // the editor's own download would come from the Document Server, past
      // the portal's access decision and signature check.
      permissions: { edit: mode === 'edit', download: false },
    },
    documentType: DOCUMENT_FORMATS[document.format].documentType,
    editorConfig: {
      callbackUrl: internalDocumentUrl(config, document.id, 'callback'),
      lang: language,
      mode,
      user,
      coEditing: { mode: 'fast', change: false },
      plugins: {
        autostart: [plugin.guid],
        pluginsData: [mode === 'view' ? plugin.viewConfigUrl : plugin.configUrl],
        options: {
          [plugin.guid]: {
            opentdfUrl: config.opentdfPublicUrl,
            documentId: document.id,
            copyGuard: config.copyGuard,
            mission: document.mission,
            policy,
            ...releases,
          } satisfies PluginOptions,
        },
      },
    },
  };
}

// The Document Server only accepts a configuration whose fields are repeated,
// signed, in the `token` field.
export async function signEditorConfig(editorConfig: EditorConfig, secret: string): Promise<SignedEditorConfig> {
  return { ...editorConfig, token: await signOnlyofficeToken({ ...editorConfig }, secret) };
}
