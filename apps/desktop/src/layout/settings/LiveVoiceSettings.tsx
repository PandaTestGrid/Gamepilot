/** Duplex-model profiles (小钢炮 / Google Live / custom) with fast switching. */
import { Plus, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';
import {
  LIVE_PROVIDER_PRESETS,
  isLiveProviderLabel,
  liveProviderOf,
  liveProviderPreset,
  type LiveProviderId,
} from '@/lib/voice/live-providers';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';

const CUSTOM_MODEL = '__custom__';

const inputCls =
  'h-6 w-full rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none';

function Field({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <label className="block space-y-0.5">
      <span className="block text-badge text-fg">{label}</span>
      {children}
    </label>
  );
}

export function LiveVoiceSettings(): ReactNode {
  const baseUrl = useLiveVideoStore((state) => state.baseUrl);
  const apiKey = useLiveVideoStore((state) => state.apiKey);
  const model = useLiveVideoStore((state) => state.model);
  const profiles = useLiveVideoStore((state) => state.profiles);
  const activeProfileId = useLiveVideoStore((state) => state.activeProfileId);
  const setConfig = useLiveVideoStore((state) => state.setConfig);
  const selectProfile = useLiveVideoStore((state) => state.selectProfile);
  const addProfile = useLiveVideoStore((state) => state.addProfile);
  const updateProfile = useLiveVideoStore((state) => state.updateProfile);
  const removeProfile = useLiveVideoStore((state) => state.removeProfile);
  const models = useAiModelsStore((state) => state.models);
  const activeModelId = useAiModelsStore((state) => state.activeId);
  const direct = useDualBrainStore((state) => state.enabled);
  const agent = models.find((item) => item.id === activeModelId) ?? models[0] ?? null;
  const activeProfile = profiles.find((item) => item.id === activeProfileId) ?? profiles[0];
  const provider = liveProviderOf(baseUrl);
  const preset = liveProviderPreset(provider);
  const presetModels = preset?.models ?? [];
  const customModel = provider !== 'custom' && !presetModels.includes(model);

  const applyProvider = (id: LiveProviderId): void => {
    const label = activeProfile?.label.trim() ?? '';
    const rename = !label || label === '新配置' || isLiveProviderLabel(label);
    if (id === 'custom') {
      updateProfile(activeProfileId, {
        baseUrl: '',
        ...(rename ? { label: '自定义' } : {}),
      });
      return;
    }
    const target = liveProviderPreset(id);
    if (!target) return;
    updateProfile(activeProfileId, {
      baseUrl: target.baseUrl,
      model: target.defaultModel,
      ...(rename ? { label: target.label } : {}),
    });
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-badge text-fg">双工模型</p>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="live-video-profile-add"
            aria-label="新增双工配置"
            title="新增配置"
            onClick={() => addProfile({ label: '新配置' })}
            className="grid size-5 place-items-center rounded-sm border border-line text-dim hover:bg-raised hover:text-fg"
          >
            <Plus className="size-3" />
          </button>
          <button
            type="button"
            data-testid="live-video-profile-delete"
            aria-label="删除双工配置"
            title="删除当前配置"
            disabled={profiles.length <= 1}
            onClick={() => removeProfile(activeProfileId)}
            className="grid size-5 place-items-center rounded-sm border border-line text-dim hover:bg-raised hover:text-failed disabled:cursor-default disabled:opacity-40"
          >
            <Trash2 className="size-3" />
          </button>
        </div>
      </div>
      <Field label="配置">
        <select
          data-testid="live-video-profile"
          value={activeProfile?.id ?? activeProfileId}
          onChange={(event) => selectProfile(event.target.value)}
          className={cn(inputCls, 'cursor-pointer')}
        >
          {profiles.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label || '未命名配置'}
            </option>
          ))}
        </select>
      </Field>
      <Field label="名称">
        <input
          data-testid="live-video-profile-label"
          value={activeProfile?.label ?? ''}
          placeholder="例如 小钢炮"
          onChange={(event) => updateProfile(activeProfileId, { label: event.target.value })}
          className={inputCls}
        />
      </Field>
      <Field label="服务商">
        <select
          data-testid="live-video-provider"
          value={provider}
          onChange={(event) => applyProvider(event.target.value as LiveProviderId)}
          className={cn(inputCls, 'cursor-pointer')}
        >
          {LIVE_PROVIDER_PRESETS.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
          <option value="custom">自定义</option>
        </select>
      </Field>
      <Field label="API Key / 短期令牌">
        <input
          data-testid="live-video-api-key"
          type="password"
          value={apiKey}
          placeholder="未填写"
          onChange={(event) => setConfig({ apiKey: event.target.value })}
          className={inputCls}
        />
      </Field>
      <Field label="实时模型">
        {provider === 'custom' ? (
          <input
            data-testid="live-video-model"
            value={model}
            placeholder="模型 ID"
            onChange={(event) => setConfig({ model: event.target.value })}
            className={inputCls}
          />
        ) : (
          <>
            <select
              data-testid="live-video-model"
              value={customModel ? CUSTOM_MODEL : model}
              onChange={(event) =>
                setConfig({ model: event.target.value === CUSTOM_MODEL ? '' : event.target.value })
              }
              className={cn(inputCls, 'cursor-pointer')}
            >
              {presetModels.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
              <option value={CUSTOM_MODEL}>自定义模型</option>
            </select>
            {customModel ? (
              <input
                data-testid="live-video-model-custom"
                value={model}
                placeholder="模型 ID"
                onChange={(event) => setConfig({ model: event.target.value })}
                className={cn(inputCls, 'mt-1')}
              />
            ) : null}
          </>
        )}
      </Field>
      <Field label="Base URL">
        <input
          data-testid="live-video-base-url"
          value={baseUrl}
          placeholder={provider === 'custom' ? 'https://…' : preset?.baseUrl}
          onChange={(event) => setConfig({ baseUrl: event.target.value })}
          className={inputCls}
        />
      </Field>
      {!direct && <div className="flex items-center justify-between rounded-sm border border-line bg-canvas px-1.5 py-1 text-badge">
        <span className="text-fg">任务执行</span>
        <span data-testid="live-video-agent" className={agent ? 'text-dim' : 'text-failed'}>
          {agent?.label || '未配置 Agent'}
        </span>
      </div>}
    </div>
  );
}
