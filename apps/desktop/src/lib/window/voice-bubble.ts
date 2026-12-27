/** Native commands for the draggable, content-sized dialogue bubble. */
import { invoke } from '@tauri-apps/api/core';

function isTauri(): boolean {
  return typeof globalThis === 'object' && '__TAURI_INTERNALS__' in globalThis;
}

export async function showVoiceBubbleWindow(): Promise<void> {
  if (isTauri()) await invoke('voice_bubble_show');
}

export async function hideVoiceBubbleWindow(): Promise<void> {
  if (isTauri()) await invoke('voice_bubble_hide');
}

/** Fit the native window to the measured pill width so transparent area does not block clicks. */
export async function resizeVoiceBubbleWindow(width: number): Promise<void> {
  if (isTauri() && Number.isFinite(width) && width > 0) await invoke('voice_bubble_resize', { width });
}
