/** Saved duplex-model profiles; the legacy single config is migrated into 小钢炮 + an optional second profile. */

export interface LiveModelProfile {
  readonly id: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
}

export interface LiveProfilesSnapshot {
  readonly profiles: readonly LiveModelProfile[];
  readonly activeId: string;
}

export const LIVE_PROFILES_STORAGE_KEY = 'gamepilot.live-video.profiles.v1';
export const LIVE_CONFIG_STORAGE_KEY = 'gamepilot.live-video.v1';
export const LIVE_LEGACY_CONFIG_STORAGE_KEY = 'gamepilot.live-audio.v1';

export const DEFAULT_LIVE_PROFILE: LiveModelProfile = {
  id: 'modelbest-minicpm-o',
  label: '小钢炮',
  baseUrl: 'https://api.modelbest.cn',
  apiKey: '',
  model: 'MiniCPM-o-5.5',
};

export const OPENAI_REALTIME_BASE_URL = 'https://api.openai.com/v1';
export const OPENAI_REALTIME_DEFAULT_MODEL = 'gpt-realtime';
export const OPENAI_REALTIME_MODELS = [
  'gpt-realtime',
  'gpt-realtime-mini',
  'gpt-4o-realtime-preview',
  'gpt-4o-mini-realtime-preview',
] as const;

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl.trim()).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function isModelBestBase(baseUrl: string): boolean {
  const host = hostOf(baseUrl);
  return host === 'api.modelbest.cn' || host.endsWith('.modelbest.cn');
}

export function isGoogleLiveBase(baseUrl: string): boolean {
  return hostOf(baseUrl) === 'generativelanguage.googleapis.com';
}

export function isOpenAIRealtimeBase(baseUrl: string): boolean {
  const host = hostOf(baseUrl);
  return host === 'api.openai.com' || host.endsWith('.openai.com');
}

export function inferLiveProfileLabel(baseUrl: string, model: string): string {
  if (isGoogleLiveBase(baseUrl)) return 'Google Live';
  if (isOpenAIRealtimeBase(baseUrl)) return 'OpenAI Realtime';
  if (isModelBestBase(baseUrl)) return '小钢炮';
  return model.trim() || '自定义';
}

function normalizeProfile(value: unknown): LiveModelProfile | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : '';
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey : '';
  const label = typeof raw.label === 'string' && raw.label.trim()
    ? raw.label.trim()
    : inferLiveProfileLabel(baseUrl, model);
  return { id: raw.id.trim(), label, baseUrl, apiKey, model };
}

export function loadLiveProfiles(storage: Pick<Storage, 'getItem'>): LiveProfilesSnapshot {
  try {
    const raw = storage.getItem(LIVE_PROFILES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { profiles?: unknown; activeId?: unknown } | null;
      if (parsed && Array.isArray(parsed.profiles)) {
        const profiles = parsed.profiles
          .map(normalizeProfile)
          .filter((item): item is LiveModelProfile => item !== null);
        if (profiles.length > 0) {
          const activeId = typeof parsed.activeId === 'string' && profiles.some((item) => item.id === parsed.activeId)
            ? parsed.activeId
            : (profiles[0]?.id ?? DEFAULT_LIVE_PROFILE.id);
          return { profiles, activeId };
        }
      }
    }
  } catch {
    // Fall back to the single-config migration below.
  }

  try {
    const legacyRaw = storage.getItem(LIVE_CONFIG_STORAGE_KEY) ?? storage.getItem(LIVE_LEGACY_CONFIG_STORAGE_KEY);
    if (!legacyRaw) {
      return { profiles: [DEFAULT_LIVE_PROFILE], activeId: DEFAULT_LIVE_PROFILE.id };
    }
    const legacy = JSON.parse(legacyRaw) as { baseUrl?: unknown; apiKey?: unknown; model?: unknown } | null;
    const baseUrl = typeof legacy?.baseUrl === 'string' ? legacy.baseUrl.trim() : '';
    const model = typeof legacy?.model === 'string' ? legacy.model.trim() : '';
    const apiKey = typeof legacy?.apiKey === 'string' ? legacy.apiKey : '';
    if (baseUrl && !isModelBestBase(baseUrl)) {
      const migrated: LiveModelProfile = {
        id: 'profile-legacy',
        label: inferLiveProfileLabel(baseUrl, model),
        baseUrl,
        apiKey,
        model: model || DEFAULT_LIVE_PROFILE.model,
      };
      return { profiles: [DEFAULT_LIVE_PROFILE, migrated], activeId: DEFAULT_LIVE_PROFILE.id };
    }
    const profile: LiveModelProfile = {
      ...DEFAULT_LIVE_PROFILE,
      baseUrl: baseUrl || DEFAULT_LIVE_PROFILE.baseUrl,
      model: model || DEFAULT_LIVE_PROFILE.model,
      apiKey,
    };
    return { profiles: [profile], activeId: profile.id };
  } catch {
    return { profiles: [DEFAULT_LIVE_PROFILE], activeId: DEFAULT_LIVE_PROFILE.id };
  }
}

export function saveLiveProfiles(
  storage: Pick<Storage, 'setItem'>,
  snapshot: LiveProfilesSnapshot,
): void {
  try {
    storage.setItem(LIVE_PROFILES_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Local storage may be full/unavailable; the current session still works.
  }
}

export function saveLegacyLiveConfig(
  storage: Pick<Storage, 'setItem'>,
  profile: Pick<LiveModelProfile, 'baseUrl' | 'apiKey' | 'model'>,
): void {
  try {
    storage.setItem(
      LIVE_CONFIG_STORAGE_KEY,
      JSON.stringify({ baseUrl: profile.baseUrl, apiKey: profile.apiKey, model: profile.model }),
    );
  } catch {
    // Same as above.
  }
}

export function createLiveProfileId(existing: readonly LiveModelProfile[]): string {
  const base = `profile-${Date.now().toString(36)}`;
  let id = base;
  let suffix = 1;
  while (existing.some((item) => item.id === id)) {
    suffix += 1;
    id = `${base}-${suffix}`;
  }
  return id;
}
