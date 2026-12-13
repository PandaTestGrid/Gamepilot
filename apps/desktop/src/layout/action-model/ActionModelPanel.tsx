/**
 * 右侧「操作模型」面板：启停控制 + 模型返回的实时键位 + 当前键位规则。
 *
 * 模型配置在「设置 → 操作模型」；这里只负责运行和展示（挂在 AI 会话栏里，不遮画面）。
 */
import { Hand, ImageIcon, Keyboard, Pause, Play, Square } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import { buildKeyBindings } from '@/lib/ai/gamescaling';
import {
  pauseActionModel,
  releaseActionInput,
  resumeActionModel,
  startActionModel,
  stopActionModel,
} from '@/lib/ai/action-runner';
import { useActionModelStore } from '@/stores/actionModel.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';

export function ActionModelPanel(): ReactNode {
  const [tab, setTab] = useState<'frame' | 'actions' | 'keys'>('frame');
  const running = useActionModelStore((state) => state.running);
  const paused = useActionModelStore((state) => state.paused);
  const error = useActionModelStore((state) => state.error);
  const lastResult = useActionModelStore((state) => state.lastResult);
  const lastImage = useActionModelStore((state) => state.lastImage);
  const lastLatencyMs = useActionModelStore((state) => state.lastLatencyMs);
  const lastWidth = useActionModelStore((state) => state.lastWidth);
  const lastHeight = useActionModelStore((state) => state.lastHeight);
  const model = useActionModelStore((state) => state.config.model);
  const maxSide = useActionModelStore((state) => state.config.maxSide);
  const gameRules = useActionModelStore((state) => state.config.gameRules);
  const update = useActionModelStore((state) => state.update);
  const profile = useGameProfileStore(
    (state) => state.profiles.find((item) => item.id === state.activeId) ?? null,
  );
  const keyBindings = profile ? buildKeyBindings(profile.buttons ?? []) : '';

  return (
    <div className="min-h-0 flex-1 space-y-2 overflow-auto p-2.5">
      <div className="flex items-center gap-1.5">
        {running ? (
          <>
            <button
              type="button"
              data-testid={paused ? 'action-model-resume' : 'action-model-pause'}
              onClick={paused ? resumeActionModel : pauseActionModel}
              className="flex h-6 items-center gap-1 rounded-sm border border-line px-2 text-badge text-fg hover:bg-bg-active"
            >
              {paused ? <Play className="size-3" /> : <Pause className="size-3" />}
              {paused ? '继续' : '暂停'}
            </button>
            <button
              type="button"
              data-testid="action-model-stop"
              onClick={stopActionModel}
              className="flex h-6 items-center gap-1 rounded-sm border border-failed/60 px-2 text-badge text-failed hover:bg-failed/10"
            >
              <Square className="size-3" /> 停止
            </button>
          </>
        ) : (
          <button
            type="button"
            data-testid="action-model-start"
            onClick={startActionModel}
            className="flex h-6 items-center gap-1 rounded-sm bg-brand px-2 text-badge font-medium text-[#0b0d12] hover:opacity-90"
          >
            <Play className="size-3" /> 启动
          </button>
        )}
        <button
          type="button"
          data-testid="action-model-release"
          onClick={releaseActionInput}
          className="flex h-6 items-center gap-1 rounded-sm border border-line px-2 text-badge text-fg hover:bg-bg-active"
        >
          <Hand className="size-3" /> 全部松开
        </button>
        {error ? <p className="min-w-0 flex-1 truncate text-badge text-failed">{error}</p> : null}
      </div>

      <div className="rounded-sm border border-line p-2">
        <label className="block space-y-1">
          <span className="text-badge font-medium text-fg">任务 / 规则</span>
          <textarea
            data-testid="action-model-task"
            value={gameRules}
            onChange={(event) => update({ gameRules: event.target.value })}
            rows={4}
            placeholder="目标、什么时候打/躲…"
            className="w-full resize-y rounded-sm border border-line bg-canvas px-1.5 py-1 text-badge text-fg focus:border-brand focus:outline-none"
          />
        </label>
      </div>

      <div className="rounded-sm border border-line p-2">
        <dl className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] text-faint">
          <dt>帧分辨率</dt>
          <dd data-testid="action-model-resolution" className="text-right text-fg">
            {lastWidth ? `${lastWidth}×${lastHeight}` : '—'}
          </dd>
          <dt>决策耗时</dt>
          <dd data-testid="action-model-latency" className="text-right text-fg">
            {lastLatencyMs !== null ? `${Math.round(lastLatencyMs)} ms` : '—'}
          </dd>
          <dt>模型</dt>
          <dd className="truncate text-right text-fg">{model}</dd>
        </dl>
        <label className="mt-1.5 flex items-center justify-between text-[10px] text-faint">
          画质
          <select
            data-testid="action-model-panel-max-side"
            value={maxSide}
            onChange={(event) => update({ maxSide: Number(event.target.value) })}
            className="h-5 rounded-sm border border-line bg-canvas px-1 text-badge text-fg focus:border-brand focus:outline-none"
          >
            <option value={480}>480</option>
            <option value={640}>640</option>
            <option value={960}>960</option>
            <option value={1280}>1280</option>
            <option value={0}>原图</option>
          </select>
        </label>
      </div>

      <div role="tablist" aria-label="操作模型详情" className="flex gap-1 border-b border-line pb-1">
        {([['frame', '画面'], ['actions', '最近动作'], ['keys', '键位']] as const).map(([id, label]) => (
          <button key={id} id={`action-detail-${id}`} type="button" role="tab" aria-selected={tab === id} aria-controls={`action-panel-${id}`} onClick={() => setTab(id)} className={`h-6 rounded-sm px-2 text-badge ${tab === id ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg'}`}>{label}</button>
        ))}
      </div>
      <div hidden={tab !== 'frame'} role="tabpanel" id="action-panel-frame" aria-labelledby="action-detail-frame" className="rounded-sm border border-line p-2">
        <p className="mb-1 flex items-center gap-1 text-badge font-medium text-fg">
          <ImageIcon className="size-3.5 text-brand" />
          模型看的画面
        </p>
        {lastImage ? (
          <img
            src={lastImage}
            alt="模型输入画面"
            className="mx-auto max-h-[min(32vh,260px)] max-w-full rounded-sm bg-canvas object-contain"
          />
        ) : (
          <p className="text-[10px] text-faint">—</p>
        )}
      </div>

      <div hidden={tab !== 'actions'} role="tabpanel" id="action-panel-actions" aria-labelledby="action-detail-actions" className="rounded-sm border border-line p-2">
        <p className="mb-1 flex items-center gap-1 text-badge font-medium text-fg">
          <Keyboard className="size-3.5 text-brand" />
          最近动作
        </p>
        {lastResult ? (
          <div className="space-y-1">
            <p className="text-[10px] text-faint">
              鼠标 {lastResult.mouse ? lastResult.mouse.join(' ') : '—'}
            </p>
            <div className="grid grid-cols-6 gap-1">
              {lastResult.steps.map((keys, index) => (
                <div
                  key={index}
                  className="rounded-sm border border-line/70 bg-canvas px-1 py-0.5 text-center"
                >
                  <p className="text-[9px] text-faint">{index * 33}ms</p>
                  <p className="truncate text-badge text-fg">{keys.length ? keys.join(' ') : '—'}</p>
                </div>
              ))}
            </div>
            <pre className="whitespace-pre-wrap break-words text-[10px] leading-relaxed text-dim">
              {lastResult.action}
            </pre>
          </div>
        ) : (
          <p className="text-[10px] text-faint">尚未运行</p>
        )}
      </div>

      <div hidden={tab !== 'keys'} role="tabpanel" id="action-panel-keys" aria-labelledby="action-detail-keys" className="rounded-sm border border-line p-2">
        <p className="mb-1 text-badge font-medium text-fg">键位</p>
        {keyBindings ? (
          <pre className="whitespace-pre-wrap break-words text-[10px] leading-relaxed text-dim">
            {keyBindings}
          </pre>
        ) : (
          <p className="text-[10px] text-faint">未启用游戏档案</p>
        )}
      </div>
    </div>
  );
}
