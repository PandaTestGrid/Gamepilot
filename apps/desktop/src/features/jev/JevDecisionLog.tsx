/**
 * Jev 积木的决策日志：只显示 `jev_*` 事件（开始 / 决策 / 回答 / 动作 / 停止）。
 * 由面板按设备 + runId 过滤后传进来；这里只负责排版。
 *
 * 高度由外层 Panel 控制；头部可以折叠（折叠后只剩 26px 标题行）。
 */
import { ChevronDown, ChevronRight } from 'lucide-react';
import { type ReactNode } from 'react';

import { JEV_EVENT_LABELS } from '@/features/jev/jev-labels';
import type { TraceEventView } from '@/types';

function textOf(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function answerText(value: unknown): string {
  if (value && typeof value === 'object') {
    const data = value as Record<string, unknown>;
    const choice = data.choice ?? data.answer ?? data.selection ?? data.text ?? data.value;
    if (typeof choice === 'string' || typeof choice === 'number') {
      return String(choice);
    }
    const probability = data.noul ?? data.probability ?? data.score;
    if (typeof probability === 'number') {
      return probability.toFixed(2);
    }
  }
  return textOf(value);
}

function eventDetail(event: TraceEventView): string {
  if (event.message.trim()) {
    return event.message;
  }
  const extra = event.extra;
  if (!extra) {
    return '';
  }
  const answers = extra.answers;
  if (Array.isArray(answers)) {
    return answers
      .map((item) => {
        if (!item || typeof item !== 'object') {
          return '';
        }
        const data = item as Record<string, unknown>;
        const id = textOf(data.questionId ?? data.question_id ?? data.id);
        const value = answerText(data);
        const confidence = typeof data.confidence === 'number' ? ` (${data.confidence.toFixed(2)})` : '';
        return id ? `${id}=${value}${confidence}` : '';
      })
      .filter(Boolean)
      .join(' · ');
  }
  if (answers && typeof answers === 'object') {
    return Object.entries(answers as Record<string, unknown>)
      .map(([id, value]) => `${id}=${answerText(value)}`)
      .join(' · ');
  }
  const action = extra.action;
  if (action && typeof action === 'object') {
    const data = action as Record<string, unknown>;
    const label = textOf(data.label) || textOf(data.id) || '动作';
    const result = textOf(extra.result);
    return `${label}${result ? ` · ${result}` : ''}`;
  }
  const step = extra.step;
  if (step === undefined) {
    return '';
  }
  const elementCount = Array.isArray(extra.elementIds) ? extra.elementIds.length : undefined;
  return `第 ${textOf(step)} 步${elementCount === undefined ? '' : ` · ${elementCount} 个元素`}`;
}

function eventTime(event: TraceEventView): string {
  return new Date(event.ts * 1000).toLocaleTimeString('zh-CN', { hour12: false });
}

/** 事件标签：扁平化，不按类型上色（只靠文字区分）。 */
function eventLabel(type: string): string {
  return JEV_EVENT_LABELS[String(type)] ?? String(type);
}

export function JevDecisionLog({
  events,
  running,
  step,
  collapsed,
  onToggle,
}: {
  events: readonly TraceEventView[];
  running: boolean;
  step?: number;
  collapsed: boolean;
  onToggle: () => void;
}): ReactNode {
  return (
    <section
      data-testid="jev-decision-log"
      className="flex h-full min-h-0 flex-col border-t border-line bg-panel"
    >
      <div className="flex h-[26px] shrink-0 items-center gap-2 border-b border-line px-1">
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={collapsed ? '展开决策日志' : '收起决策日志'}
          title={collapsed ? '展开决策日志（也可以拖上面的分隔线）' : '收起决策日志'}
          onClick={onToggle}
          className="flex size-5 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
        >
          {collapsed ? <ChevronRight className="size-3" /> : <ChevronDown className="size-3" />}
        </button>
        <span className="shrink-0 text-badge text-dim">决策日志</span>
        {running ? (
          <span className="shrink-0 text-badge text-faint">
            运行中{typeof step === 'number' ? ` · 第 ${step} 步` : ''}
          </span>
        ) : null}
        {!collapsed && events.length > 0 ? (
          <span className="ml-auto shrink-0 text-[10px] text-faint">{events.length} 条</span>
        ) : null}
      </div>
      {!collapsed ? (
        <div
          role="log"
          aria-live="polite"
          data-testid="jev-decision-log-body"
          className="min-h-0 flex-1 overflow-auto px-2 py-1 font-mono text-[10px] leading-4"
        >
          {events.map((event) => (
            <div
              key={`${event.seq}:${event.type}`}
              className="flex min-w-0 gap-1.5 rounded-sm px-0.5 hover:bg-raised/60"
            >
              <span className="shrink-0 tabular-nums text-faint">{eventTime(event)}</span>
              <span className="w-8 shrink-0 text-faint">{eventLabel(String(event.type))}</span>
              <span className="min-w-0 truncate text-dim" title={eventDetail(event)}>
                {eventDetail(event)}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
