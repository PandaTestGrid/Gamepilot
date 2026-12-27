/** Native commands for the click-through left-side dialogue bubble. */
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
