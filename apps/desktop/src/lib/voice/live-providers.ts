/** Built-in duplex providers and their realtime model presets. */
import {
  DEFAULT_LIVE_PROFILE,
  isGoogleLiveBase,
  isModelBestBase,
} from './live-model-profiles';

export type LiveProviderId = 'modelbest' | 'google' | 'custom';

export interface LiveProviderPreset {
  readonly id: Exclude<LiveProviderId, 'custom'>;
  readonly label: string;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly models: readonly string[];
}

export const LIVE_PROVIDER_PRESETS: readonly LiveProviderPreset[] = [
  {
    id: 'modelbest',
    label: DEFAULT_LIVE_PROFILE.label,
    baseUrl: DEFAULT_LIVE_PROFILE.baseUrl,
    defaultModel: DEFAULT_LIVE_PROFILE.model,
    models: [DEFAULT_LIVE_PROFILE.model],
  },
  {
    id: 'google',
    label: 'Google Live',
    baseUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-live-1',
    models: [
      'gemini-live-1',
      'gemini-live-duplex-1',
      'gemini-4-live',
      'gemini-3.8-live',
      'gemini-3.8-live-extended-thinking',
      'gemini-3.1-flash-live-preview',
      'gemini-2.5-flash-native-audio-preview-12-2025',
    ],
  },
];

export function liveProviderOf(baseUrl: string): LiveProviderId {
  if (isGoogleLiveBase(baseUrl)) return 'google';
  if (isModelBestBase(baseUrl)) return 'modelbest';
  return 'custom';
}

export function liveProviderPreset(id: LiveProviderId): LiveProviderPreset | null {
  if (id === 'custom') return null;
  return LIVE_PROVIDER_PRESETS.find((item) => item.id === id) ?? null;
}

export function isLiveProviderLabel(label: string): boolean {
  return LIVE_PROVIDER_PRESETS.some((item) => item.label === label);
}
