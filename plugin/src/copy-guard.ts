import { useEffect, useState } from 'preact/hooks';
import type { PluginInfo } from './onlyoffice.ts';

// A protected portion's text shows where its reader may read it, and a copy
// of it would hold it in clear, outside its envelope and the access rules
// that go with it. Every element that shows that text carries this attribute,
// and while the guard is on, a copy, a cut or a drag that would take any of
// it is refused, and the page says why. Selecting it, typing in the panel's
// fields and pasting into them stay as they are.
export const GUARDED_TEXT: { readonly 'data-copy-guarded': 'true' } = { 'data-copy-guarded': 'true' };

const GUARDED_TEXT_SELECTOR = '[data-copy-guarded]';
const REFUSED_EVENTS = ['copy', 'cut', 'dragstart'] as const;
// How long the message stays once the last copy was refused.
const MESSAGE_MS = 6_000;

// The host says in the plugin's options whether the guard is on. Only an
// explicit no turns it off: the guard is on by default, and an editor that
// does not say stays guarded.
export function copyGuardOf(info: PluginInfo): boolean {
  const options = info.options;
  return !(typeof options === 'object' && options !== null && 'copyGuard' in options && options.copyGuard === false);
}

// Whether a copy, a cut or a drag that starts at `target` would take the text
// of a protected portion. In a text field, a copy takes what is selected in
// it; elsewhere it takes what the page selects, which may start in another
// element than the one that holds the target, as after a select-all.
function takesPortionText(target: EventTarget | null): boolean {
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  const guarded = element?.closest(GUARDED_TEXT_SELECTOR) ?? null;
  if (guarded instanceof HTMLTextAreaElement) {
    return guarded.selectionStart !== guarded.selectionEnd;
  }
  if (guarded !== null) {
    return true;
  }
  const selection = document.getSelection();
  if (selection === null || selection.isCollapsed) {
    return false;
  }
  return Array.from(document.querySelectorAll(GUARDED_TEXT_SELECTOR)).some((candidate) => selection.containsNode(candidate, true));
}

// Refuses, while `enabled`, every copy, cut and drag that would take a
// portion's text out of the page. True while the page shows why: for a few
// seconds after the last refusal.
export function useCopyGuard(enabled: boolean): boolean {
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setRefused(false);
      return;
    }
    let hide: ReturnType<typeof setTimeout> | null = null;
    const refuse = (event: Event): void => {
      if (!takesPortionText(event.target)) {
        return;
      }
      event.preventDefault();
      setRefused(true);
      if (hide !== null) {
        clearTimeout(hide);
      }
      hide = setTimeout(() => {
        hide = null;
        setRefused(false);
      }, MESSAGE_MS);
    };
    // In the capture phase, before any other handler of the page.
    for (const name of REFUSED_EVENTS) {
      document.addEventListener(name, refuse, true);
    }
    return () => {
      for (const name of REFUSED_EVENTS) {
        document.removeEventListener(name, refuse, true);
      }
      if (hide !== null) {
        clearTimeout(hide);
      }
    };
  }, [enabled]);
  return enabled && refused;
}
