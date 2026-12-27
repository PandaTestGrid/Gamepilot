/** Notify both the current window and other GamePilot windows after an extension changes. */
export const EXTENSIONS_CHANGED_EVENT = 'gamepilot:extensions-changed';
const REVISION_KEY = 'gamepilot:extensions-revision';

export function publishExtensionChange(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(REVISION_KEY, crypto.randomUUID());
  } catch {
    // Same-window listeners still receive the event.
  }
  window.dispatchEvent(new Event(EXTENSIONS_CHANGED_EVENT));
}

export function onExtensionChange(listener: () => void): () => void {
  const storage = (event: StorageEvent): void => {
    if (event.key === REVISION_KEY || event.key === null) listener();
  };
  window.addEventListener(EXTENSIONS_CHANGED_EVENT, listener);
  window.addEventListener('storage', storage);
  return () => {
    window.removeEventListener(EXTENSIONS_CHANGED_EVENT, listener);
    window.removeEventListener('storage', storage);
  };
}
