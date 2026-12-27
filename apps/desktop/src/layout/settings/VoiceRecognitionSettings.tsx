/** Speech-recognition card: local SenseVoice or a custom remote STT endpoint. */
import type { ReactNode } from 'react';

import { LocalSttSettings } from '@/layout/settings/LocalSttSettings';
import { SegmentedChoice } from '@/layout/settings/SegmentedChoice';
import {
  isLocalSttModel,
  LOCAL_STT_MODEL,
  type VoiceEarlyMode,
  type VoiceSttProtocol,
} from '@/lib/voice/config';
import { useVoiceStore } from '@/stores/voice.store';

type SpeechEngine = 'local' | 'custom';

const inputCls =
  'h-6 w-full min-w-0 rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none';

const CUSTOM_PROTOCOLS: ReadonlyArray<{ readonly value: VoiceSttProtocol; readonly label: string }> = [
  { value: 'auto', label: '自动检测' },
  { value: 'chat', label: '对话模型听音频' },
  { value: 'openai', label: 'OpenAI 转写' },
  { value: 'deepseek', label: 'DeepSeek ASR' },
  { value: 'local', label: '本地识别（离线）' },
];

const EARLY_MODES: ReadonlyArray<{ readonly value: VoiceEarlyMode; readonly label: string }> = [
  { value: 'auto', label: '自动（本地识别才开启）' },
  { value: 'on', label: '开启' },
  { value: 'off', label: '关闭' },
];

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }): ReactNode {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
      <span className="text-badge text-dim">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function VoiceRecognitionSettings(): ReactNode {
  const protocol = useVoiceStore((state) => state.protocol);
  const model = useVoiceStore((state) => state.model);
  const baseUrl = useVoiceStore((state) => state.baseUrl);
  const apiKey = useVoiceStore((state) => state.apiKey);
  const language = useVoiceStore((state) => state.language);
  const early = useVoiceStore((state) => state.early);
  const speakReplies = useVoiceStore((state) => state.speakReplies);
  const setSettings = useVoiceStore((state) => state.setSettings);
  const engine: SpeechEngine = protocol === 'local' ? 'local' : 'custom';

  const selectEngine = (next: SpeechEngine): void => {
    if (next === 'local') {
      setSettings({ protocol: 'local', model: LOCAL_STT_MODEL });
      return;
    }
    if (protocol === 'local') {
      setSettings({ protocol: 'auto', model: '' });
    }
  };

  return (
    <section className="space-y-2 rounded-sm border border-line bg-canvas/40 p-2.5">
      <p className="text-badge text-fg">语音识别</p>
      <Row label="引擎">
        <SegmentedChoice
          label="语音识别引擎"
          value={engine}
          options={[
            { value: 'local', label: '本地', testId: 'voice-engine-local' },
            { value: 'custom', label: '自定义 API', testId: 'voice-engine-custom' },
          ]}
          onChange={selectEngine}
        />
      </Row>
      {engine === 'local' ? (
        <LocalSttSettings />
      ) : (
        <div className="space-y-1.5">
          <Row label="识别方式">
            <select
              data-testid="voice-protocol"
              value={protocol}
              onChange={(event) => {
                const next = event.target.value as VoiceSttProtocol;
                if (next === 'local') {
                  setSettings({ protocol: next, model: LOCAL_STT_MODEL });
                } else {
                  setSettings(isLocalSttModel(model) ? { protocol: next, model: '' } : { protocol: next });
                }
              }}
              className={inputCls}
            >
              {CUSTOM_PROTOCOLS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </Row>
          <Row label="识别模型">
            <input
              data-testid="voice-model"
              value={model}
              placeholder="留空使用当前 AI 模型"
              onChange={(event) => {
                const value = event.target.value;
                setSettings(isLocalSttModel(value) ? { model: value, protocol: 'local' } : { model: value });
              }}
              className={inputCls}
            />
          </Row>
          <Row label="Base URL">
            <input
              data-testid="voice-base-url"
              value={baseUrl}
              placeholder="留空用当前 AI 模型"
              onChange={(event) => setSettings({ baseUrl: event.target.value })}
              className={inputCls}
            />
          </Row>
          <Row label="API Key">
            <input
              data-testid="voice-api-key"
              type="password"
              value={apiKey}
              placeholder="留空用当前 AI 模型"
              onChange={(event) => setSettings({ apiKey: event.target.value })}
              className={inputCls}
            />
          </Row>
        </div>
      )}
      <details className="rounded-sm border border-line bg-canvas px-2 py-1.5">
        <summary className="cursor-pointer text-badge text-dim">识别高级</summary>
        <div className="mt-2 space-y-1.5">
          <Row label="语言">
            <input
              data-testid="voice-language"
              value={language}
              placeholder="自动检测（如 zh / en）"
              onChange={(event) => setSettings({ language: event.target.value })}
              className={inputCls}
            />
          </Row>
          <Row label="提前识别">
            <select
              data-testid="voice-early"
              value={early}
              onChange={(event) => setSettings({ early: event.target.value as VoiceEarlyMode })}
              className={inputCls}
            >
              {EARLY_MODES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </Row>
        </div>
      </details>
      <label className="flex items-center gap-2 text-badge text-fg">
        <input
          type="checkbox"
          data-testid="voice-speak-replies"
          checked={speakReplies}
          onChange={(event) => setSettings({ speakReplies: event.target.checked })}
          className="size-3 accent-[var(--brand)]"
        />
        朗读回复
      </label>
    </section>
  );
}
