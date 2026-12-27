/** Protocol card: HTTP vision LLM uses the active AI model; realtime choices use live profiles. */
import { useState, type ReactNode } from 'react';

import {
  DEFAULT_LIVE_PROFILE,
  isGoogleLiveBase,
  isModelBestBase,
} from '@/lib/voice/live-model-profiles';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useVoiceModelStore } from '@/stores/voiceModel.store';
import { LiveVoiceSettings } from './LiveVoiceSettings';
import { SegmentedChoice } from './SegmentedChoice';

type ApiProtocol = 'http' | 'modelbest' | 'google' | 'custom';

const GOOGLE_BASE_URL = 'https://generativelanguage.googleapis.com';
const GOOGLE_DEFAULT_MODEL = 'gemini-live-1';
const PROVIDER_LABELS = new Set([DEFAULT_LIVE_PROFILE.label, 'Google Live', '自定义']);

function providerOf(baseUrl: string): 'modelbest' | 'google' | 'custom' {
  if (isGoogleLiveBase(baseUrl)) return 'google';
  if (isModelBestBase(baseUrl)) return 'modelbest';
  return 'custom';
}

const inputCls =
  'h-6 w-full min-w-0 rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none';

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }): ReactNode {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
      <span className="text-badge text-dim">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function HttpApiKeyField({ modelId, saved }: { readonly modelId: string; readonly saved: string }): ReactNode {
  const update = useAiModelsStore((state) => state.update);
  const [draft, setDraft] = useState('');
  return (
    <div className="flex items-center gap-1">
      <input
        data-testid="voice-http-api-key"
        type="password"
        value={draft}
        placeholder={saved ? '已保存（输入可替换）' : '未填写'}
        onChange={(event) => {
          const value = event.target.value;
          setDraft(value);
          update(modelId, { apiKey: value });
        }}
        className={inputCls}
      />
      {saved ? (
        <button
          type="button"
          data-testid="voice-http-api-key-clear"
          onClick={() => {
            setDraft('');
            update(modelId, { apiKey: '' });
          }}
          className="h-6 shrink-0 rounded-sm border border-line px-1.5 text-badge text-dim hover:bg-raised hover:text-fg"
        >
          清除
        </button>
      ) : null}
    </div>
  );
}

function HttpLlmFields(): ReactNode {
  const models = useAiModelsStore((state) => state.models);
  const activeId = useAiModelsStore((state) => state.activeId);
  const update = useAiModelsStore((state) => state.update);
  const activeModel = models.find((item) => item.id === activeId) ?? models[0] ?? null;
  if (!activeModel) {
    return <p className="text-badge text-pending">未配置视觉模型：先在「AI 模型」添加一个 OpenAI 兼容模型。</p>;
  }
  return (
    <div className="space-y-1.5">
      <Row label="API Base URL">
        <input
          data-testid="voice-http-base-url"
          value={activeModel.baseUrl}
          onChange={(event) => update(activeModel.id, { baseUrl: event.target.value })}
          className={inputCls}
        />
      </Row>
      <Row label="Vision Model">
        <input
          data-testid="voice-http-model"
          value={activeModel.model}
          onChange={(event) => update(activeModel.id, { model: event.target.value })}
          className={inputCls}
        />
      </Row>
      <Row label="API Key">
        <HttpApiKeyField key={activeModel.id} modelId={activeModel.id} saved={activeModel.apiKey} />
      </Row>
    </div>
  );
}

export function VoiceProtocolSettings(): ReactNode {
  const protocol = useVoiceModelStore((state) => state.protocol);
  const setProtocol = useVoiceModelStore((state) => state.setProtocol);
  const liveBaseUrl = useLiveVideoStore((state) => state.baseUrl);
  const liveActive = useLiveVideoStore((state) => state.active);
  const dualBrain = useDualBrainStore((state) => state.enabled);
  const setDualBrain = useDualBrainStore((state) => state.setEnabled);
  const provider = providerOf(liveBaseUrl);
  const options: Array<{ value: ApiProtocol; label: string; testId: string }> = [
    { value: 'http', label: 'HTTP LLM', testId: 'voice-protocol-http' },
    { value: 'modelbest', label: '小钢炮', testId: 'voice-protocol-modelbest' },
    { value: 'google', label: 'Google Live', testId: 'voice-protocol-google' },
  ];
  if (protocol === 'realtime' && provider === 'custom') {
    options.push({ value: 'custom', label: '自定义', testId: 'voice-protocol-custom' });
  }
  const selected: ApiProtocol = protocol === 'http' ? 'http' : provider;

  const selectProtocol = (next: ApiProtocol): void => {
    if (next === 'http') {
      setProtocol('http');
      return;
    }
    setProtocol('realtime');
    if (next === 'custom') return;
    const target = next === 'google'
      ? { baseUrl: GOOGLE_BASE_URL, defaultModel: GOOGLE_DEFAULT_MODEL, label: 'Google Live' }
      : {
          baseUrl: DEFAULT_LIVE_PROFILE.baseUrl,
          defaultModel: DEFAULT_LIVE_PROFILE.model,
          label: DEFAULT_LIVE_PROFILE.label,
        };
    const live = useLiveVideoStore.getState();
    const current = live.profiles.find((item) => item.id === live.activeProfileId);
    const label = current?.label.trim() ?? '';
    const rename = !label || label === '新配置' || PROVIDER_LABELS.has(label);
    live.updateProfile(live.activeProfileId, {
      baseUrl: target.baseUrl,
      model: target.defaultModel,
      ...(rename ? { label: target.label } : {}),
    });
  };

  return (
    <section className="space-y-2 rounded-sm border border-line bg-canvas/40 p-2.5">
      <p className="text-badge text-fg">视觉推理与实时 API</p>
      <Row label="协议">
        <SegmentedChoice label="协议" value={selected} options={options} onChange={selectProtocol} />
      </Row>
      {protocol === 'realtime' ? (
        <Row label="实时双脑">
          <label
            className="flex h-6 items-center justify-between gap-2 rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg"
            title={liveActive ? '通话中不可切换' : '快脑使用双工模型，慢脑使用当前 AI 模型'}
          >
            <span>慢脑：当前 AI 模型</span>
            <input
              data-testid="dual-brain-toggle"
              type="checkbox"
              checked={dualBrain}
              disabled={liveActive}
              onChange={(event) => setDualBrain(event.target.checked)}
              className="size-3.5 accent-[var(--color-brand)]"
            />
          </label>
        </Row>
      ) : null}
      {protocol === 'http' ? <HttpLlmFields /> : <LiveVoiceSettings />}
    </section>
  );
}
