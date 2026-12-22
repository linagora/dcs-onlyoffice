import { createContext } from 'preact';
import { useContext, useId } from 'preact/hooks';

// What sets apart the identifiers of one render root from those of another
// root of the same page, such as the portal's upload forms: Preact numbers
// them from the same start in each root.
export const IdPrefix = createContext('');

// An identifier unique in the page, for a field and what describes it.
export function usePageId(): string {
  return `${useContext(IdPrefix)}${useId()}`;
}
