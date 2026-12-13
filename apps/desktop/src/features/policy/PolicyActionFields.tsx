/**
 * 动作叶子（skill）的表单：点击 / 双击 / 长按 / 触点（识别器图片或坐标）、按键、输入文字、滑动、延时。
 *
 * 与流程图「动作」组对齐（引擎 `core/policy_execution.py:parse_action` 同口径）：
 * - 点击 `tap` / `click` / `double_click` / `long_press`：`target`（识别器）或 `x` + `y` 二选一；
 *   长按额外 `duration_ms`（默认 600）；
 * - 触点 `touch`：`phase`（down/move/up）+ `x` + `y`；
 * - 按键：规范字段 `name`；输入文字：规范字段 `text`；
 * - 滑动：起点 `x`/`y` + 终点 `to: [x, y]`，时长 `duration_ms`；
 * - 延时：`duration_ms`（毫秒）。
 *
 * 识别器目标直接用 `RecognizerPicker`（带模板预览，可更换/在策略节点里录制）。
 */
import { type ReactNode, useId } from 'react';

import { PolicyNavigationFields } from './PolicyNavigationFields';
import { PolicyField } from '@/features/policy/PolicyField';
import { RecognizerPicker } from '@/components/recognizers/RecognizerPicker';
import { keysForPlatform, keyValueLabel } from '@/lib/flow/flow-key-params';
import {
  asPolicyRecord,
  POLICY_CLICK_ACTION_TYPES,
  POLICY_SKILL_ACTION_TYPES,
} from '@/lib/policy/policy-model';
import { cn } from '@/lib/utils';

const ACTION_LABELS: Readonly<Record<string, string>> = {
  click: '点击',
  tap: '点击（tap）',
  double_click: '双击',
  long_press: '长按',
  touch: '触点',
  key: '按键',
  text: '输入文字',
  swipe: '滑动',
  delay: '延时',
  nav_locate: '定位角色',
  nav_move_to: '移动到路点',
};

const CLICK_LIKE = POLICY_CLICK_ACTION_TYPES;

const TOUCH_PHASES = [
  { id: 'down', label: '按下' },
  { id: 'move', label: '移动' },
  { id: 'up', label: '松开' },
] as const;

const POSITION_MODES = [
  { id: 'recognizer', label: '识别器' },
  { id: 'coords', label: '坐标' },
] as const;

/** 旧写法里与规范字段冲突的已知别名（迁移时删掉；其余未知字段一律保留） */
const LEGACY_VALUE = ['value'] as const;
const LEGACY_TO = ['to_x', 'to_y'] as const;
const LEGACY_SECONDS = ['seconds'] as const;

/** 系统键（返回/桌面/最近任务/电源/音量）与游戏键盘键（字母数字/F1-F12/方向键…）分两组 */
const SYSTEM_KEYS = keysForPlatform('android');
const GAME_KEYS = keysForPlatform('windows').filter(
  (item) => !SYSTEM_KEYS.some((system) => system.id === item.id),
);

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : fallback;
}

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 归一化坐标：写回前钳在 0..1（引擎只认归一化坐标） */
function coord(value: string, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(1, Math.max(0, Number(parsed.toFixed(3))));
}

function actionName(action: Readonly<Record<string, unknown>>): string {
  return str(action.name).trim() || str(action.value);
}

function actionText(action: Readonly<Record<string, unknown>>): string {
  return typeof action.text === 'string' ? action.text : typeof action.value === 'string' ? action.value : '';
}

function actionTo(action: Readonly<Record<string, unknown>>): { x: number; y: number } {
  const to = action.to;
  if (Array.isArray(to) && to.length === 2) {
    const points: readonly unknown[] = to;
    const rawX = points[0];
    const rawY = points[1];
    if (
      typeof rawX === 'number' &&
      Number.isFinite(rawX) &&
      typeof rawY === 'number' &&
      Number.isFinite(rawY)
    ) {
      return { x: rawX, y: rawY };
    }
  }
  return { x: num(action.to_x, 0.5), y: num(action.to_y, 0.2) };
}

export function PolicyActionFields({
  params,
  onChange,
  recognizerLabels,
  nodeId,
  compact = false,
}: {
  readonly params: Readonly<Record<string, unknown>>;
  readonly onChange: (params: Record<string, unknown>) => void;
  readonly recognizerLabels: readonly string[];
  readonly nodeId: string;
  readonly compact?: boolean;
}): ReactNode {
  const action = asPolicyRecord(params.action) ?? {};
  const fieldId = useId();
  const rawType = str(action.type) || 'click';
  const kind = rawType;
  const clickLike = (CLICK_LIKE as readonly string[]).includes(kind);
  const knownTypes = POLICY_SKILL_ACTION_TYPES as readonly string[];

  const target = str(action.target);
  const positionMode = target ? 'recognizer' : 'coords';
  const swipeTo = actionTo(action);
  const keyValue = actionName(action);
  const textValue = actionText(action);
  const delayMs =
    typeof action.duration_ms === 'number'
      ? action.duration_ms
      : typeof action.seconds === 'number'
        ? Math.round(action.seconds * 1000)
        : 500;
  const pressMs = typeof action.duration_ms === 'number' ? action.duration_ms : 600;
  const touchPhase = str(action.phase) || 'down';

  const patchAction = (next: Readonly<Record<string, unknown>>, remove: readonly string[] = []): void => {
    const merged: Record<string, unknown> = { ...action, ...next };
    for (const item of remove) {
      delete merged[item];
    }
    onChange({ ...params, action: merged });
  };

  /** 换动作类型时补齐该类型真正需要的规范字段（否则存出来的 action 到运行时才报缺参数）。 */
  const onType = (nextType: string): void => {
    if (nextType === rawType) {
      return;
    }
    if (nextType === 'nav_locate' || nextType === 'nav_move_to') {
      onChange({ ...params, action: { type: nextType, ...(nextType === 'nav_move_to' ? { calibrated: false } : {}) } });
      return;
    }
    if (rawType === 'nav_locate' || rawType === 'nav_move_to') {
      const defaults: Record<string, Record<string, unknown>> = {
        click: { x: 0.5, y: 0.5 }, tap: { x: 0.5, y: 0.5 }, double_click: { x: 0.5, y: 0.5 },
        long_press: { x: 0.5, y: 0.5, duration_ms: 600 }, touch: { x: 0.5, y: 0.5, phase: 'down' },
        key: { name: 'back' }, text: { text: '' }, swipe: { x: 0.5, y: 0.8, to: [0.5, 0.2], duration_ms: 300 }, delay: { duration_ms: 500 },
      };
      onChange({ ...params, action: { type: nextType, ...defaults[nextType] } });
      return;
    }
    const dropOtherFields = ['name', 'text', 'to', 'to_x', 'to_y', 'duration_ms', 'phase'];
    if ((CLICK_LIKE as readonly string[]).includes(nextType)) {
      const keepPressMs = nextType === 'long_press';
      const drop = (target ? dropOtherFields : ['target', ...dropOtherFields]).filter(
        (key) => !(keepPressMs && key === 'duration_ms'),
      );
      patchAction(
        {
          type: nextType,
          ...(target ? {} : { x: num(action.x, 0.5), y: num(action.y, 0.5) }),
          ...(keepPressMs ? { duration_ms: pressMs } : {}),
        },
        drop,
      );
      return;
    }
    if (nextType === 'touch') {
      patchAction(
        { type: 'touch', phase: touchPhase, x: num(action.x, 0.5), y: num(action.y, 0.5) },
        ['target', 'name', 'text', 'to', 'to_x', 'to_y', 'duration_ms'],
      );
      return;
    }
    if (nextType === 'key') {
      patchAction(
        { type: 'key', name: keyValue || 'back' },
        [...LEGACY_VALUE, 'target', 'x', 'y', 'text', 'to', 'to_x', 'to_y', 'duration_ms'],
      );
      return;
    }
    if (nextType === 'text') {
      patchAction(
        { type: 'text', text: textValue },
        [...LEGACY_VALUE, 'target', 'x', 'y', 'name', 'to', 'to_x', 'to_y', 'duration_ms'],
      );
      return;
    }
    if (nextType === 'swipe') {
      patchAction(
        {
          type: 'swipe',
          x: num(action.x, 0.5),
          y: num(action.y, 0.8),
          to: [swipeTo.x, swipeTo.y],
          duration_ms: num(action.duration_ms, 300),
        },
        ['target', 'name', 'text', ...LEGACY_TO],
      );
      return;
    }
    if (nextType === 'delay') {
      const durationMs =
        typeof action.duration_ms === 'number'
          ? action.duration_ms
          : typeof action.seconds === 'number'
            ? Math.round(action.seconds * 1000)
            : 500;
      patchAction(
        { type: 'delay', duration_ms: durationMs },
        ['target', 'x', 'y', 'name', 'text', 'to', 'to_x', 'to_y', ...LEGACY_SECONDS],
      );
      return;
    }
    patchAction({ type: nextType });
  };

  const onPosition = (nextMode: string): void => {
    if (nextMode === positionMode) {
      return;
    }
    if (nextMode === 'recognizer') {
      const pick = target || recognizerLabels[0] || '';
      if (!pick) {
        return;
      }
      patchAction({ target: pick }, ['x', 'y']);
      return;
    }
    patchAction({ x: num(action.x, 0.5), y: num(action.y, 0.5) }, ['target']);
  };

  const patchSwipe = (next: {
    readonly x?: number;
    readonly y?: number;
    readonly toX?: number;
    readonly toY?: number;
    readonly durationMs?: number;
  }): void => {
    patchAction(
      {
        x: next.x ?? num(action.x, 0.5),
        y: next.y ?? num(action.y, 0.8),
        to: [next.toX ?? swipeTo.x, next.toY ?? swipeTo.y],
        duration_ms: next.durationMs ?? num(action.duration_ms, 300),
      },
      LEGACY_TO,
    );
  };

  const inputCls = cn(
    'w-full rounded-sm border border-line bg-canvas px-1.5 text-fg focus:border-brand focus:outline-none',
    compact ? 'h-5 text-[10px]' : 'h-6 text-badge',
  );

  return (
    <div className={cn('space-y-2', compact && 'space-y-1.5')} data-testid="policy-action-fields">
      <PolicyField id={`policy-action-type-${fieldId}`} label="动作">
        <select
          aria-label="动作类型"
          data-testid="policy-action-type"
          value={rawType}
          onChange={(event) => onType(event.target.value)}
          className={inputCls}
        >
          {!knownTypes.includes(rawType) ? <option value={rawType}>{rawType}</option> : null}
          {POLICY_SKILL_ACTION_TYPES.map((item) => (
            <option key={item} value={item}>
              {ACTION_LABELS[item] ?? item}
            </option>
          ))}
        </select>
      </PolicyField>

      {kind === 'nav_locate' || kind === 'nav_move_to' ? (
        <PolicyNavigationFields action={action} onChange={(next) => onChange({ ...params, action: next })} />
      ) : null}

      {clickLike ? (
        <>
          <PolicyField id={`policy-action-position-${fieldId}`} label="定位">
            <select
              data-testid="policy-action-position"
              value={positionMode}
              onChange={(event) => onPosition(event.target.value)}
              className={inputCls}
            >
              {POSITION_MODES.map((item) => (
                <option
                  key={item.id}
                  value={item.id}
                  disabled={item.id === 'recognizer' && positionMode !== 'recognizer' && recognizerLabels.length === 0}
                >
                  {item.label}
                </option>
              ))}
            </select>
          </PolicyField>
          {positionMode === 'recognizer' ? (
            <div data-testid="policy-action-target">
              <RecognizerPicker
                value={target}
                labels={recognizerLabels}
                policyNodeId={nodeId}
                policyRecSlot={0}
                compact={compact}
                previewMaxHeight={compact ? 44 : undefined}
                showThreshold={!compact}
                onChange={(label) => patchAction({ target: label })}
              />
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-1">
              <PolicyField id={`policy-action-x-${fieldId}`} label="X">
                <input
                  aria-label="点击 X"
                  data-testid="policy-action-x"
                  value={num(action.x, 0.5)}
                  inputMode="decimal"
                  onChange={(event) => patchAction({ x: coord(event.target.value, num(action.x, 0.5)) })}
                  className={inputCls}
                />
              </PolicyField>
              <PolicyField id={`policy-action-y-${fieldId}`} label="Y">
                <input
                  aria-label="点击 Y"
                  data-testid="policy-action-y"
                  value={num(action.y, 0.5)}
                  inputMode="decimal"
                  onChange={(event) => patchAction({ y: coord(event.target.value, num(action.y, 0.5)) })}
                  className={inputCls}
                />
              </PolicyField>
            </div>
           )}
          {kind === 'long_press' ? (
            <PolicyField id={`policy-action-press-${fieldId}`} label="按住时长（毫秒）">
              <input
                aria-label="长按时长"
                data-testid="policy-action-press-duration"
                value={pressMs}
                inputMode="numeric"
                onChange={(event) =>
                  patchAction({
                    duration_ms: Math.max(1, Math.round(Number(event.target.value) || 1)),
                  })
                }
                className={inputCls}
              />
            </PolicyField>
          ) : null}
        </>
      ) : null}

      {kind === 'touch' ? (
        <>
          <PolicyField id={`policy-action-phase-${fieldId}`} label="触点">
            <select
              aria-label="触点动作"
              data-testid="policy-action-phase"
              value={touchPhase}
              onChange={(event) => patchAction({ phase: event.target.value })}
              className={inputCls}
            >
              {TOUCH_PHASES.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </PolicyField>
          <div className="grid grid-cols-2 gap-1">
            <PolicyField id={`policy-action-touch-x-${fieldId}`} label="X">
              <input
                aria-label="触点 X"
                data-testid="policy-action-x"
                value={num(action.x, 0.5)}
                inputMode="decimal"
                onChange={(event) => patchAction({ x: coord(event.target.value, num(action.x, 0.5)) })}
                className={inputCls}
              />
            </PolicyField>
            <PolicyField id={`policy-action-touch-y-${fieldId}`} label="Y">
              <input
                aria-label="触点 Y"
                data-testid="policy-action-y"
                value={num(action.y, 0.5)}
                inputMode="decimal"
                onChange={(event) => patchAction({ y: coord(event.target.value, num(action.y, 0.5)) })}
                className={inputCls}
              />
            </PolicyField>
          </div>
        </>
      ) : null}

      {kind === 'key' ? (
        <PolicyField id={`policy-action-key-${fieldId}`} label="按键">
          <select
            aria-label="按键"
            data-testid="policy-action-key"
            value={keyValue || 'back'}
            onChange={(event) => patchAction({ name: event.target.value }, LEGACY_VALUE)}
            className={inputCls}
          >
            {![...SYSTEM_KEYS, ...GAME_KEYS].some((item) => item.id === keyValue) ? (
              <option value={keyValue}>{keyValueLabel(keyValue)}</option>
            ) : null}
            <optgroup label="系统键">
              {SYSTEM_KEYS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="键盘">
              {GAME_KEYS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </optgroup>
          </select>
        </PolicyField>
      ) : null}

      {kind === 'text' ? (
        <PolicyField id={`policy-action-text-${fieldId}`} label="文本">
          <input
            aria-label="输入文本"
            data-testid="policy-action-text"
            value={textValue}
            spellCheck={false}
            onChange={(event) => patchAction({ text: event.target.value }, LEGACY_VALUE)}
            className={inputCls}
          />
        </PolicyField>
      ) : null}

      {kind === 'swipe' ? (
        <>
          <div className="grid grid-cols-2 gap-1">
            <PolicyField id={`policy-action-sx-${fieldId}`} label="起点 X">
              <input
                aria-label="滑动起点 X"
                data-testid="policy-action-x"
                value={num(action.x, 0.5)}
                inputMode="decimal"
                onChange={(event) => patchSwipe({ x: coord(event.target.value, num(action.x, 0.5)) })}
                className={inputCls}
              />
            </PolicyField>
            <PolicyField id={`policy-action-sy-${fieldId}`} label="起点 Y">
              <input
                aria-label="滑动起点 Y"
                data-testid="policy-action-y"
                value={num(action.y, 0.8)}
                inputMode="decimal"
                onChange={(event) => patchSwipe({ y: coord(event.target.value, num(action.y, 0.8)) })}
                className={inputCls}
              />
            </PolicyField>
            <PolicyField id={`policy-action-tx-${fieldId}`} label="终点 X">
              <input
                aria-label="滑动终点 X"
                data-testid="policy-action-to-x"
                value={swipeTo.x}
                inputMode="decimal"
                onChange={(event) => patchSwipe({ toX: coord(event.target.value, swipeTo.x) })}
                className={inputCls}
              />
            </PolicyField>
            <PolicyField id={`policy-action-ty-${fieldId}`} label="终点 Y">
              <input
                aria-label="滑动终点 Y"
                data-testid="policy-action-to-y"
                value={swipeTo.y}
                inputMode="decimal"
                onChange={(event) => patchSwipe({ toY: coord(event.target.value, swipeTo.y) })}
                className={inputCls}
              />
            </PolicyField>
          </div>
          <PolicyField id={`policy-action-duration-${fieldId}`} label="时长（毫秒）">
            <input
              aria-label="滑动时长"
              data-testid="policy-action-duration"
              value={num(action.duration_ms, 300)}
              inputMode="numeric"
              onChange={(event) =>
                patchSwipe({ durationMs: Math.max(1, Math.round(Number(event.target.value) || 1)) })
              }
              className={inputCls}
            />
          </PolicyField>
        </>
      ) : null}

      {kind === 'delay' ? (
        <PolicyField id={`policy-action-duration-${fieldId}`} label="时长（毫秒）">
          <input
            aria-label="延时时长"
            data-testid="policy-action-duration"
            value={delayMs}
            inputMode="numeric"
            onChange={(event) =>
              patchAction(
                { duration_ms: Math.max(1, Math.round(Number(event.target.value) || 1)) },
                LEGACY_SECONDS,
              )
            }
            className={inputCls}
          />
        </PolicyField>
      ) : null}

    </div>
  );
}
