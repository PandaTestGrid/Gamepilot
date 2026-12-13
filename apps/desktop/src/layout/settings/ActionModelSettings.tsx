/**
 * 设置 → 操作模型：只放模型配置（Base URL / Key / 模型 / 模式 / 游戏规则 / 采样参数）。
 *
 * 启停与实时键位在右侧「操作模型」面板（AI 会话栏切换过去），不在这里遮画面。
 */
import { type ReactNode } from 'react';

import { useActionModelStore } from '@/stores/actionModel.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';

const inputCls =
  'h-6 w-full rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none';

function Field({
  label,
  hint,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <label className="block space-y-0.5">
      <span className="flex items-baseline gap-1 text-badge text-fg">
        {label}
        {hint ? <span className="text-[10px] font-normal text-faint">{hint}</span> : null}
      </span>
      {children}
    </label>
  );
}

export function ActionModelSettings(): ReactNode {
  const config = useActionModelStore((state) => state.config);
  const update = useActionModelStore((state) => state.update);
  const profile = useGameProfileStore(
    (state) => state.profiles.find((item) => item.id === state.activeId) ?? null,
  );

  const set = (patch: Partial<typeof config>): void => update(patch);

  return (
    <div className="grid grid-cols-2 gap-2 rounded-sm border border-line p-2">
      <Field label="Base URL">
        <input
          data-testid="action-model-base-url"
          value={config.baseUrl}
          onChange={(event) => set({ baseUrl: event.target.value })}
          className={inputCls}
        />
      </Field>
      <Field label="模型 ID">
        <input
          data-testid="action-model-id"
          value={config.model}
          onChange={(event) => set({ model: event.target.value })}
          className={inputCls}
        />
      </Field>
      <Field label="API Key" hint="本地模型可留空">
        <input
          data-testid="action-model-key"
          type="password"
          value={config.apiKey}
          onChange={(event) => set({ apiKey: event.target.value })}
          className={inputCls}
        />
      </Field>
      <Field label="模式">
        <select
          data-testid="action-model-mode"
          value={config.mode}
          onChange={(event) => set({ mode: event.target.value as typeof config.mode })}
          className={inputCls}
        >
          <option value="llamacpp">llamacpp（GGUF）</option>
          <option value="vllm">vllm</option>
        </select>
      </Field>
      <Field label="画质">
        <select
          data-testid="action-model-max-side"
          value={config.maxSide}
          onChange={(event) => set({ maxSide: Number(event.target.value) })}
          className={inputCls}
        >
          <option value={480}>480（最快）</option>
          <option value={640}>640</option>
          <option value={960}>960</option>
          <option value={1280}>1280</option>
          <option value={0}>原图</option>
        </select>
      </Field>
      <Field label="游戏名">
        <input
          data-testid="action-model-game-name"
          value={config.gameName}
          placeholder={profile?.name ?? ''}
          onChange={(event) => set({ gameName: event.target.value })}
          className={inputCls}
        />
      </Field>
      <div className="grid grid-cols-3 gap-1.5">
        <Field label="历史帧数">
          <input
            data-testid="action-model-history"
            type="number"
            min={0}
            max={8}
            value={config.historyLen}
            onChange={(event) => set({ historyLen: Number(event.target.value) })}
            className={inputCls}
          />
        </Field>
        <Field label="温度">
          <input
            data-testid="action-model-temperature"
            type="number"
            step={0.1}
            value={config.temperature}
            onChange={(event) => set({ temperature: Number(event.target.value) })}
            className={inputCls}
          />
        </Field>
        <Field label="最大 token">
          <input
            data-testid="action-model-max-tokens"
            type="number"
            value={config.maxTokens}
            onChange={(event) => set({ maxTokens: Number(event.target.value) })}
            className={inputCls}
          />
        </Field>
      </div>
      <div className="col-span-2">
        <Field label="游戏规则" hint="写进 system prompt 的 **Game Rules**">
          <textarea
            data-testid="action-model-game-rules"
            value={config.gameRules}
            onChange={(event) => set({ gameRules: event.target.value })}
            rows={4}
            className="w-full rounded-sm border border-line bg-canvas px-1.5 py-1 text-badge text-fg focus:border-brand focus:outline-none"
          />
        </Field>
      </div>
    </div>
  );
}
