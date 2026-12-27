import { ArrowUp, ChevronDown, CornerUpRight, ListPlus, Square, Zap } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import type { AgentTaskMode } from '@/lib/ai/agent-task-scheduler';
import { cn } from '@/lib/utils';

const MODES = [
  { mode: 'queue', label: '排队', Icon: ListPlus },
  { mode: 'steer', label: '引导', Icon: CornerUpRight },
  { mode: 'replace', label: '打断并执行', Icon: Zap },
] as const;

interface Props {
  readonly busy: boolean;
  readonly hasDraft: boolean;
  readonly canSteer: boolean;
  readonly taskId?: string;
  readonly submit: (mode: AgentTaskMode) => void;
  readonly stop?: () => void;
  readonly stopLabel?: string;
  readonly inCall?: boolean;
}

export function AiTaskSendControls({ busy, hasDraft, canSteer, taskId, submit, stop, stopLabel, inCall }: Props): ReactNode {
  const [openFor, setOpenFor] = useState<string | null>(null);
  const target = taskId ?? 'direct';
  const stopping = busy && Boolean(stop);
  const showSplitSend = busy && !stop && hasDraft;
  const showMenu = showSplitSend && openFor === target;
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!showMenu) return;
    menu.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpenFor(null);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [showMenu]);

  const sendLabel = busy ? '排队' : inCall ? '发送指令' : '发送';
  const stopTitle = stopLabel ?? '停止任务';
  const primaryLabel = stopping ? stopTitle : sendLabel;
  const primaryClass = showSplitSend
    ? 'grid h-full w-6 shrink-0 place-items-center hover:bg-black/10 focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-current'
    : cn(
        'grid size-6 shrink-0 place-items-center rounded-full border transition-colors focus-visible:outline-1 focus-visible:outline-brand',
        stopping
          ? 'border-line bg-raised text-fg hover:bg-active'
          : hasDraft
            ? 'border-brand bg-brand text-canvas enabled:hover:bg-black/10'
            : 'cursor-default border-line bg-raised text-faint',
      );

  return (
    <div ref={root} className="relative flex shrink-0 items-center gap-1" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpenFor(null);
    }}>
      <div className={showSplitSend
        ? 'flex h-6 items-stretch overflow-hidden rounded-full border border-brand bg-brand text-canvas transition-colors'
        : undefined}
      >
        <button
          type="button"
          data-testid={stopping ? 'ai-chat-stop' : inCall ? undefined : 'ai-chat-send'}
          aria-label={primaryLabel}
          title={primaryLabel}
          disabled={!stopping && !hasDraft}
          onClick={() => {
            if (stopping) {
              stop?.();
              return;
            }
            setOpenFor(null);
            submit('queue');
          }}
          className={primaryClass}
        >
          {stopping
            ? <Square className="size-3 fill-current" strokeWidth={1.75} />
            : <ArrowUp className="size-3.5" strokeWidth={2.25} />}
        </button>
        {showSplitSend ? (
          <button
            ref={trigger}
            type="button"
            aria-label="发送方式"
            title="发送方式"
            aria-haspopup="menu"
            aria-expanded={showMenu}
            aria-controls={showMenu ? menuId : undefined}
            onClick={() => setOpenFor(showMenu ? null : target)}
            className="grid w-5 shrink-0 place-items-center border-l border-current/25 hover:bg-black/10 focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-current"
          >
            <ChevronDown className="size-3" />
          </button>
        ) : null}
      </div>
      {showMenu ? (
        <div ref={menu} id={menuId} role="menu" aria-label="发送方式"
          className="absolute right-0 bottom-full z-30 mb-1.5 min-w-36 rounded-lg border border-line bg-panel p-1 shadow-lg"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              event.preventDefault();
              setOpenFor(null);
              trigger.current?.focus();
            } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
              event.preventDefault();
              const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
              const index = items.indexOf(document.activeElement as HTMLButtonElement);
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
                (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
              items[next]?.focus();
            }
          }}>
          {MODES.map(({ mode, label, Icon }) => (
            <button key={mode} type="button" role="menuitem" disabled={mode === 'steer' && !canSteer}
              className="flex min-h-8 w-full items-center gap-2 rounded px-2 text-left text-badge whitespace-nowrap text-fg hover:bg-raised focus-visible:bg-raised focus-visible:outline-none disabled:text-faint"
              onClick={() => { setOpenFor(null); submit(mode); }}>
              <Icon className="size-3.5 shrink-0 text-dim" />{label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
