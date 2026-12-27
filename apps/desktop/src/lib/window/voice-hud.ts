/** Native window commands for the always-on-top voice companion bar. */
import { invoke } from '@tauri-apps/api/core';

import { useVoiceHudStore } from '@/stores/voiceHud.store';

function isTauri(): boolean {
  return typeof globalThis === 'object' && '__TAURI_INTERNALS__' in globalThis;
}

export async function openVoiceHudWindow(): Promise<void> {
  if (isTauri()) await invoke('voice_hud_open');
}

export async function closeVoiceHudWindow(): Promise<void> {
  if (isTauri()) await invoke('voice_hud_close');
}

/** Show/hide the native overlay first; only persist `visible` after the window command succeeds. */
export async function setVoiceHudVisible(visible: boolean): Promise<void> {
  if (visible) await openVoiceHudWindow();
  else await closeVoiceHudWindow();
  useVoiceHudStore.getState().setVisible(visible);
}

export async function focusVoiceHudMainWindow(): Promise<void> {
  if (isTauri()) await invoke('focus_main_window');
}
