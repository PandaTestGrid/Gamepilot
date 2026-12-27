/** 语音识别配置：单独填 Base URL / Key 时不抢 AI 模型配置；留空回退到当前 AI 模型。 */

export type VoiceSttProtocol = 'auto' | 'openai' | 'deepseek' | 'chat' | 'local';
export type VoiceEarlyMode = 'auto' | 'on' | 'off';

export interface VoiceSettings {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly protocol: VoiceSttProtocol;
  readonly language: string;
  readonly early: VoiceEarlyMode;
  readonly speakReplies: boolean;
}

export interface ResolvedVoiceConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly protocol: VoiceSttProtocol;
  readonly language: string;
}

export type VoiceConfigResult =
  | { readonly ok: true; readonly config: ResolvedVoiceConfig }
  | { readonly ok: false; readonly error: string };

export const EMPTY_VOICE_SETTINGS: VoiceSettings = {
  baseUrl: '',
  apiKey: '',
  model: '',
  protocol: 'auto',
  language: '',
  early: 'auto',
  speakReplies: false,
};

export const LOCAL_STT_MODEL = 'sensevoice:int8';
export const LOCAL_STT_SPECS = [LOCAL_STT_MODEL] as const;

export function isLocalSttModel(value: string): boolean {
  return [...LOCAL_STT_SPECS, 'whisper:small', 'whisper:turbo'].includes(value.trim());
}

export function normalizeLocalSettings(settings: VoiceSettings): VoiceSettings {
  if (settings.protocol === 'local' || (settings.protocol === 'auto' && isLocalSttModel(settings.model))) {
    return { ...settings, protocol: 'local', model: LOCAL_STT_MODEL };
  }
  return settings;
}

export function isLoopbackUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export function resolveVoiceConfig(
  settings: VoiceSettings,
  fallback: { readonly baseUrl?: string; readonly apiKey?: string } | null,
): VoiceConfigResult {
  const baseUrl = settings.baseUrl.trim() || fallback?.baseUrl?.trim() || '';
  const apiKey = settings.apiKey.trim() || fallback?.apiKey?.trim() || '';
  const model = settings.model.trim();
  if (settings.protocol === 'local' || (settings.protocol === 'auto' && isLocalSttModel(model))) {
    return {
      ok: true,
      config: {
        baseUrl: '',
        apiKey: '',
        model: LOCAL_STT_MODEL,
        protocol: 'local',
        language: settings.language.trim(),
      },
    };
  }
  if (!baseUrl) {
    return {
      ok: false,
      error: '没有语音识别的 Base URL：到「设置 → 语音」填写，或先配置 AI 模型',
    };
  }
  if (!model) {
    return {
      ok: false,
      error: '没有语音识别模型：到「设置 → 语音」填写（例如 gemini/gemini-3.1-flash-lite 或 whisper-1）',
    };
  }
  return {
    ok: true,
    config: {
      baseUrl,
      apiKey,
      model,
      protocol: settings.protocol,
      language: settings.language.trim(),
    },
  };
}
