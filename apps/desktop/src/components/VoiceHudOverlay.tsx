/** Always-on-top companion bar: task, inline instruction, stop/end and latest caption. */
import {
  ArrowUp,
  AudioLines,
  GripVertical,
  LoaderCircle,
  Maximize2,
  Mic,
  Play,
  Square,
  X,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import {
  VOICE_HUD_CHANNEL,
  isVoiceHudMessage,
  type VoiceHudAction,
  type VoiceHudMessage,
  type VoiceHudSnapshot,
} from '@/lib/voice/hud-state';

const EMPTY: VoiceHudSnapshot = {
  mode: 'idle',
  active: false,
  task: '',
  status: '待命',
  caption: '',
  listening: false,
  stop: 'none',
  canEnd: false,
  device: '',
  notice: '',
};

const ghostButton =
  'grid size-6 shrink-0 place-items-center rounded-sm border border-line text-dim hover:bg-raised hover:text-fg';

export function VoiceHudOverlay(): ReactNode {
  const [snapshot, setSnapshot] = useState<VoiceHudSnapshot>(EMPTY);
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState('');
  const channel = useRef<BroadcastChannel | null>(null);
  const sequence = useRef(0);

  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    document.body.style.overflow = 'hidden';
    const current = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(VOICE_HUD_CHANNEL);
    channel.current = current;
    if (!current) return undefined;
    const receive = (event: MessageEvent<unknown>): void => {
      const message = event.data;
      if (!isVoiceHudMessage(message)) return;
      if (message.kind === 'state') {
        setSnapshot(message.snapshot);
        return;
      }
      if (message.kind === 'ack' && !message.ok) {
        setNotice(message.message || '操作失败');
      }
    };
    current.addEventListener('message', receive);
    current.postMessage({ kind: 'request' } satisfies VoiceHudMessage);
    return () => {
      current.removeEventListener('message', receive);
      current.close();
      channel.current = null;
    };
  }, []);

  const post = (action: VoiceHudAction): void => {
    setNotice('');
    sequence.current += 1;
    channel.current?.postMessage({
      kind: 'action',
      id: `voice-hud-${sequence.current}`,
      action,
    } satisfies VoiceHudMessage);
  };

  const submit = (): void => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    setNotice('');
    post({ type: 'submit', text });
  };

  const errorText = notice || snapshot.notice;
  const task = snapshot.task || (snapshot.active ? '正在处理…' : '语音待命');
  const caption = errorText || snapshot.caption || (snapshot.active ? snapshot.status : '等待语音指令');
  const captionTone = errorText ? 'text-failed' : snapshot.caption ? 'text-fg' : 'text-dim';
  const busy = snapshot.active && snapshot.stop !== 'resume';
  const stopLabel = snapshot.stop === 'resume' ? '继续' : '停止';

  return (
    <div className="fixed inset-0 flex p-2" data-testid="voice-hud-root">
      <section
        role="region"
        aria-label="语音画面浮层"
        data-testid="voice-hud"
        className="flex h-full min-h-0 w-full flex-col overflow-hidden rounded-md border border-line bg-panel text-fg"
      >
        <header className="flex h-8 shrink-0 items-center gap-1 border-b border-line px-2">
          <div data-tauri-drag-region className="flex min-w-0 flex-1 cursor-move items-center gap-1.5 self-stretch">
            <GripVertical className="size-3.5 shrink-0 text-faint" aria-hidden="true" />
            <span className="text-[10px] font-semibold tracking-wide text-brand">当前任务</span>
            {snapshot.device ? (
              <span className="truncate rounded-sm border border-line px-1 py-px text-[10px] text-dim">{snapshot.device}</span>
            ) : null}
          </div>
          <button type="button" data-testid="voice-hud-focus" aria-label="打开主窗口" title="打开主窗口" className={ghostButton} onClick={() => post({ type: 'focus' })}>
            <Maximize2 className="size-3" />
          </button>
          <button type="button" data-testid="voice-hud-close" aria-label="隐藏浮层" title="隐藏浮层" className={ghostButton} onClick={() => post({ type: 'close' })}>
            <X className="size-3" />
          </button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-1.5 px-2 py-1.5">
          <div className="flex min-w-0 shrink-0 items-center gap-2">
            <span className="grid size-6 shrink-0 place-items-center rounded-sm border border-line bg-raised">
              {snapshot.listening ? (
                <AudioLines className="size-3.5 text-brand" />
              ) : busy ? (
                <LoaderCircle className="size-3.5 animate-spin text-brand" />
              ) : (
                <Mic className={`size-3.5 ${snapshot.active ? 'text-dim' : 'text-faint'}`} />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <p data-testid="voice-hud-task" className="truncate text-body font-medium text-fg" title={snapshot.task || undefined}>
                {task}
              </p>
              <p data-testid="voice-hud-status" className="truncate text-[11px] text-dim">
                {snapshot.status}
              </p>
            </div>
            {snapshot.stop !== 'none' ? (
              <button
                type="button"
                data-testid="voice-hud-stop"
                onClick={() => post({ type: 'stop' })}
                className={`flex h-6 shrink-0 items-center gap-1 rounded-sm border px-2 text-badge ${
                  snapshot.stop === 'resume'
                    ? 'border-brand/50 text-brand hover:bg-brand/10'
                    : 'border-failed/50 text-failed hover:bg-failed/10'
                }`}
              >
                {snapshot.stop === 'resume' ? <Play className="size-3" /> : <Square className="size-3" />}
                {stopLabel}
              </button>
            ) : null}
            {snapshot.canEnd ? (
              <button
                type="button"
                data-testid="voice-hud-end"
                onClick={() => post({ type: 'end' })}
                className="h-6 shrink-0 rounded-sm border border-line px-2 text-badge text-dim hover:bg-raised hover:text-fg"
              >
                结束
              </button>
            ) : null}
          </div>

          <div className="flex h-8 min-w-0 shrink-0 items-center gap-2 rounded-sm border border-line bg-canvas px-2 focus-within:border-brand/70">
            <AudioLines className={`size-3.5 shrink-0 ${snapshot.listening ? 'text-brand' : 'text-faint'}`} aria-hidden="true" />
            <input
              data-testid="voice-hud-input"
              aria-label="浮层指令"
              value={draft}
              placeholder="输入指令…"
              spellCheck={false}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  submit();
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-body text-fg outline-none placeholder:text-faint"
            />
            <button
              type="button"
              data-testid="voice-hud-send"
              aria-label="发送指令"
              title="发送指令"
              disabled={!draft.trim()}
              onClick={submit}
              className="grid size-6 shrink-0 place-items-center rounded-sm text-brand hover:bg-raised disabled:cursor-default disabled:text-faint disabled:hover:bg-transparent"
            >
              <ArrowUp className="size-4" />
            </button>
          </div>

          <div className="flex min-h-0 flex-1 items-start gap-1.5 overflow-hidden pt-0.5">
            <span className={`mt-1 size-2 shrink-0 rounded-full ${errorText ? 'bg-failed' : snapshot.active || snapshot.caption ? 'bg-brand' : 'bg-faint'}`} aria-hidden="true" />
            <p
              data-testid="voice-hud-caption"
              aria-live="polite"
              className={`min-w-0 flex-1 whitespace-pre-wrap break-words text-body leading-5 line-clamp-2 ${captionTone}`}
            >
              {caption}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
