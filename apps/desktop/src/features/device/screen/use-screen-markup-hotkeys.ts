/** Global (window-scoped) shortcut for the screen annotation layer. */
import { useEffect } from 'react';

import { useScreenMarkupStore } from '@/stores/screenMarkup.store';

function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable
  );
}

/** Alt/Option+D toggles drawing; Escape clears the current device's marks and exits drawing. */
export function useScreenMarkupHotkeys(deviceId: string): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || isEditableTarget(event.target)) return;
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.code === 'KeyD') {
        if (event.repeat) return;
        event.preventDefault();
        useScreenMarkupStore.getState().toggleEnabled();
        return;
      }
      if (event.key !== 'Escape' || !useScreenMarkupStore.getState().enabled) return;
      event.preventDefault();
      const store = useScreenMarkupStore.getState();
      store.clear(deviceId);
      store.setEnabled(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deviceId]);
}
