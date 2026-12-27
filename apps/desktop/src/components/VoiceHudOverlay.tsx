/** Compact always-on-top companion bar: status, inline instruction and live message. */
import {
  ArrowUp,
  AudioLines,
  LoaderCircle,
  Maximize2,
  Mic,
  MicOff,
  PenLine,
  PhoneOff,
  Play,
  Square,
  X,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { VoiceInkDrawer } from '@/components/VoiceInkDrawer';
import { nextVoiceHudActionId } from '@/lib/voice/hud-action-id';
import {
  DEFAULT_VOICE_HUD_SETTINGS,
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
  bubble: null,
  aiInk: [],
  settings: DEFAULT_VOICE_HUD_SETTINGS,
};

type BadgeTone = 'idle' | 'listening' | 'busy' | 'paused' | 'error';

const toneText: Record<BadgeTone, string> = {
  idle: 'border-line text-dim',
  listening: 'border-brand/50 text-brand',
  busy: 'border-line text-fg',
  paused: 'border-line text-dim',
  error: 'border-failed/50 text-failed',
};

const ghostButton =
  'grid size-8 shrink-0 place-items-center rounded-full text-dim hover:bg-raised hover:text-fg focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand';

function badgeOf(snapshot: VoiceHudSnapshot, errorText: string): { readonly label: string; readonly tone: BadgeTone } {
  if (errorText) return { label: '出错', tone: 'error' };
  if (snapshot.stop === 'resume') return { label: '已暂停', tone: 'paused' };
  if (!snapshot.active) return { label: '待命', tone: 'idle' };
  if (snapshot.listening) return { label: '正在听', tone: 'listening' };
  if (snapshot.status.includes('播报')) return { label: '播报中', tone: 'listening' };
  if (snapshot.status.includes('停止')) return { label: '正在停止', tone: 'busy' };
  return { label: '执行中', tone: 'busy' };
}

function badgeIcon(tone: BadgeTone): ReactNode {
  if (tone === 'error' || tone === 'paused') return <MicOff className="size-3.5" aria-hidden="true" />;
  if (tone === 'listening') return <AudioLines className="size-3.5" aria-hidden="true" />;
  if (tone === 'busy') return <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />;
  return <Mic className="size-3.5" aria-hidden="true" />;
}

export function VoiceHudOverlay({
  draggable = true,
  escape = 'close',
}: {
  readonly draggable?: boolean;
  /** Escape closes the overlay in its own window; the embedded ink-window copy leaves it to the ink layer. */
  readonly escape?: 'close' | 'none';
} = {}): ReactNode {
  const [snapshot, setSnapshot] = useState<VoiceHudSnapshot>(EMPTY);
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState('');
  const channel = useRef<BroadcastChannel | null>(null);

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

  useEffect(() => {
    if (escape === 'none') return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        target.blur();
        return;
      }
      event.preventDefault();
      channel.current?.postMessage({
        kind: 'action',
        id: nextVoiceHudActionId(),
        action: snapshot.settings.drawerOpen ? { type: 'toggle-drawer' } : { type: 'close' },
      } satisfies VoiceHudMessage);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [escape, snapshot.settings.drawerOpen]);

  const post = (action: VoiceHudAction): void => {
    setNotice('');
    channel.current?.postMessage({
      kind: 'action',
      id: nextVoiceHudActionId(),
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

  const errorText = (notice || snapshot.notice).trim();
  const content = errorText || snapshot.caption || snapshot.task || (snapshot.active ? snapshot.status : '');
  const placeholder = content || '输入指令，或直接说话…';
  const hiddenMessage = content || (snapshot.active ? snapshot.status : '等待语音指令');
  const badge = badgeOf(snapshot, errorText);
  const badgeLabel = [snapshot.device, badge.label].filter(Boolean).join(' · ');
  const stopLabel = snapshot.stop === 'resume' ? '继续' : '停止';
  const statusTitle = [snapshot.device, snapshot.status].filter(Boolean).join(' · ');

  return (
    <div className="pointer-events-none fixed inset-0 flex flex-col items-center justify-start gap-2 p-2" data-testid="voice-hud-root">
      {snapshot.settings.drawerOpen ? (
        <VoiceInkDrawer settings={snapshot.settings} onAction={post} />
      ) : null}
      <section
        role="region"
        aria-label="语音画面浮层"
        data-testid="voice-hud"
        className="pointer-events-auto flex h-14 w-full max-w-[720px] items-center gap-1.5 overflow-hidden rounded-full border border-line bg-panel px-2 text-fg"
      >
        <div
          {...(draggable ? { 'data-tauri-drag-region': 'deep' } : {})}
          data-testid="voice-hud-status"
          title={`${statusTitle}${draggable && snapshot.device ? '（拖动移动浮层）' : ''}`}
          className={`flex h-10 min-w-0 max-w-[200px] shrink-0 items-center gap-1.5 rounded-full border bg-canvas pl-1 pr-2.5 ${
            draggable ? 'cursor-move' : ''
          } ${toneText[badge.tone]}`}
        >
          <span className="grid size-7 shrink-0 place-items-center rounded-full border border-line/70 bg-raised">
            {badgeIcon(badge.tone)}
          </span>
          <span className="truncate text-[11px] font-semibold tracking-wide">{badgeLabel}</span>
        </div>

        <div className="flex min-w-0 flex-1 items-center gap-1 pl-1">
          <input
            data-testid="voice-hud-input"
            aria-label="浮层指令"
            value={draft}
            placeholder={placeholder}
            title={content || undefined}
            spellCheck={false}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
            className={`min-w-0 flex-1 bg-transparent text-body text-fg outline-none ${
              errorText ? 'placeholder:text-failed' : content ? 'placeholder:text-fg' : 'placeholder:text-dim'
            }`}
          />
          <button
            type="button"
            data-testid="voice-hud-send"
            aria-label="发送指令"
            title="发送指令"
            disabled={!draft.trim()}
            onClick={submit}
            className="grid size-8 shrink-0 place-items-center rounded-full text-brand hover:bg-raised disabled:cursor-default disabled:text-faint disabled:hover:bg-transparent"
          >
            <ArrowUp className="size-4" />
          </button>
        </div>

        <span aria-hidden="true" className="mx-0.5 h-6 w-px shrink-0 bg-line" />

        <button
          type="button"
          data-testid="voice-hud-drawer"
          aria-label={snapshot.settings.drawerOpen ? '收起画笔与字幕' : '画笔与字幕'}
          aria-pressed={snapshot.settings.drawerOpen}
          title="屏幕画笔与回复字幕"
          onClick={() => post({ type: 'toggle-drawer' })}
          className={`grid size-8 shrink-0 place-items-center rounded-full hover:bg-raised ${
            snapshot.settings.drawerOpen || snapshot.settings.inkEnabled || snapshot.settings.hasInk
              ? 'text-brand'
              : 'text-dim hover:text-fg'
          }`}
        >
          <PenLine className="size-3.5" />
        </button>

        {snapshot.stop !== 'none' ? (
          <button
            type="button"
            data-testid="voice-hud-stop"
            aria-label={stopLabel}
            title={snapshot.stop === 'resume' ? '继续任务' : '停止当前任务'}
            onClick={() => post({ type: 'stop' })}
            className={`grid size-8 shrink-0 place-items-center rounded-full border ${
              snapshot.stop === 'resume'
                ? 'border-brand/50 text-brand hover:bg-brand/10'
                : 'border-failed/50 bg-failed/10 text-failed hover:bg-failed/20'
            }`}
          >
            {snapshot.stop === 'resume' ? <Play className="size-3.5" /> : <Square className="size-3.5" />}
          </button>
        ) : null}
        {snapshot.canEnd ? (
          <button
            type="button"
            data-testid="voice-hud-end"
            aria-label="结束会话"
            title="结束语音会话"
            onClick={() => post({ type: 'end' })}
            className={ghostButton}
          >
            <PhoneOff className="size-3.5" />
          </button>
        ) : null}
        <button type="button" data-testid="voice-hud-focus" aria-label="打开主窗口" title="打开主窗口" onClick={() => post({ type: 'focus' })} className={ghostButton}>
          <Maximize2 className="size-3.5" />
        </button>
        <button type="button" data-testid="voice-hud-close" aria-label="隐藏浮层" title="隐藏浮层" onClick={() => post({ type: 'close' })} className={ghostButton}>
          <X className="size-3.5" />
        </button>

        <span
          data-testid="voice-hud-caption"
          aria-live="polite"
          className={`sr-only ${errorText ? 'text-failed' : ''}`}
        >
          {hiddenMessage}
        </span>
      </section>
    </div>
  );
}
