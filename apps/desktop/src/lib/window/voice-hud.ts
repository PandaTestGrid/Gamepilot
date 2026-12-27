/** Native window commands for the foreground overlay (compact bar + full-screen ink layer). */
import { invoke } from '@tauri-apps/api/core';

function isTauri(): boolean {
  return typeof globalThis === 'object' && '__TAURI_INTERNALS__' in globalThis;
}

export async function openVoiceHudWindow(drawer: boolean): Promise<void> {
  if (isTauri()) await invoke('voice_hud_open', { drawer });
}

export async function closeVoiceHudWindow(): Promise<void> {
  if (isTauri()) await invoke('voice_hud_close');
}

export async function showInkVoiceWindow(drawing: boolean): Promise<void> {
  if (isTauri()) await invoke('voice_ink_show', { drawing });
}

export async function hideInkVoiceWindow(): Promise<void> {
  if (isTauri()) await invoke('voice_ink_hide');
}

export async function focusVoiceHudMainWindow(): Promise<void> {
  if (isTauri()) await invoke('focus_main_window');
}
