/**
 * 全画面表示. Browsers allow entering fullscreen only inside a user gesture, so the saved
 * preference is re-applied on the first tap or key press of the next visit. Leaving fullscreen
 * by any route (Esc, Android back, the toggle) clears the preference, so a tap never pulls the
 * player back into fullscreen after they chose to leave it.
 */

import { saveUiSettings, uiSettings } from './settings';

type WebkitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type WebkitElement = HTMLElement & {
  webkitRequestFullscreen?: (options?: FullscreenOptions) => Promise<void> | void;
};

const CHANGE_EVENT = 'fable:fullscreen-change';

/** False on iPhone Safari, which only allows fullscreen video. */
export function fullscreenSupported(): boolean {
  const doc = document as WebkitDocument;
  return Boolean(document.fullscreenEnabled || doc.webkitFullscreenEnabled);
}

export function isFullscreen(): boolean {
  const doc = document as WebkitDocument;
  return Boolean(document.fullscreenElement ?? doc.webkitFullscreenElement);
}

/** The request in flight, so a resume tap and the button it lands on do not fire two requests. */
let pending: Promise<void> | null = null;

export function setFullscreen(on: boolean): Promise<void> {
  if (pending) return pending;
  if (!fullscreenSupported() || on === isFullscreen()) return Promise.resolve();
  pending = request(on).finally(() => {
    pending = null;
  });
  return pending;
}

async function request(on: boolean): Promise<void> {
  try {
    if (on) {
      const root = document.documentElement as WebkitElement;
      if (root.requestFullscreen) await root.requestFullscreen({ navigationUI: 'hide' });
      else await root.webkitRequestFullscreen?.();
    } else {
      const doc = document as WebkitDocument;
      if (document.exitFullscreen) await document.exitFullscreen();
      else await doc.webkitExitFullscreen?.();
    }
  } catch {
    // Rejected (no user gesture, or blocked by the browser): the change event reports the real state.
  }
}

export function toggleFullscreen(): Promise<void> {
  return setFullscreen(!isFullscreen());
}

/** Subscribe to fullscreen state changes; returns the unsubscribe function. */
export function onFullscreenChange(listener: (on: boolean) => void): () => void {
  const handler = (): void => listener(isFullscreen());
  document.addEventListener(CHANGE_EVENT, handler);
  return () => document.removeEventListener(CHANGE_EVENT, handler);
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.closest('input, textarea, select') !== null;
}

let installed = false;

/** Install once at app start: state sync, the F key, and re-entry on the first gesture. */
export function installFullscreen(): void {
  if (installed || !fullscreenSupported()) return;
  installed = true;

  const sync = (): void => {
    const on = isFullscreen();
    if (uiSettings().fullscreen !== on) saveUiSettings({ fullscreen: on });
    document.documentElement.classList.toggle('is-fullscreen', on);
    document.dispatchEvent(new CustomEvent(CHANGE_EVENT));
  };
  document.addEventListener('fullscreenchange', sync);
  document.addEventListener('webkitfullscreenchange', sync);

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'f' && event.key !== 'F') return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    if (isTypingTarget(event.target)) return;
    event.preventDefault();
    void toggleFullscreen();
  });

  if (uiSettings().fullscreen) {
    const stop = (): void => {
      document.removeEventListener('pointerup', resume, true);
      document.removeEventListener('keydown', resume, true);
    };
    const resume = (event: Event): void => {
      if (event instanceof KeyboardEvent) {
        // Typing, shortcuts and the F key (which toggles on its own) are not a resume gesture;
        // keep waiting for a plain key or a tap instead of spending the one-shot listener.
        if (event.ctrlKey || event.metaKey || event.altKey || isTypingTarget(event.target)) return;
        if (event.key === 'f' || event.key === 'F') {
          stop();
          return;
        }
      }
      stop();
      // A tap on a fullscreen toggle starts this request first; `setFullscreen` then folds the
      // toggle's own call into it, so the two never race.
      if (uiSettings().fullscreen) void setFullscreen(true);
    };
    document.addEventListener('pointerup', resume, true);
    document.addEventListener('keydown', resume, true);
  }
}
