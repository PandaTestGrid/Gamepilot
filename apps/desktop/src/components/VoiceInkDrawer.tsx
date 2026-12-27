/** Ink and caption controls shown above the compact bar (shared by HUD and ink windows). */
import { Eraser } from 'lucide-react';
import { type ReactNode } from 'react';

import type { VoiceHudAction, VoiceHudSettings } from '@/lib/voice/hud-state';
import { INK_PALETTE, type InkTool } from '@/lib/voice/ink';

const switchTrack = 'relative h-3.5 w-7 shrink-0 rounded-full border transition-colors';
const switchKnob = 'absolute top-1/2 size-2 -translate-y-1/2 rounded-full transition-all';

function Switch({
  checked,
  label,
  testId,
  onClick,
}: {
  readonly checked: boolean;
  readonly label: string;
  readonly testId: string;
  readonly onClick: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      data-testid={testId}
      onClick={onClick}
      className="flex h-6 shrink-0 items-center gap-1.5 rounded-sm text-[10px] text-fg focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand"
    >
      <span>{label}</span>
      <span className={`${switchTrack} ${checked ? 'border-brand bg-brand/80' : 'border-line bg-raised'}`}>
        <span className={`${switchKnob} ${checked ? 'left-[16px] bg-canvas' : 'left-0.5 bg-dim'}`} />
      </span>
    </button>
  );
}

function ToolButton({
  tool,
  label,
  active,
  onSelect,
}: {
  readonly tool: InkTool;
  readonly label: string;
  readonly active: boolean;
  readonly onSelect: (tool: InkTool) => void;
}): ReactNode {
  return (
    <button
      type="button"
      data-testid={`voice-hud-tool-${tool}`}
      aria-pressed={active}
      onClick={() => onSelect(tool)}
      className={`h-6 rounded-full px-1.5 text-[10px] transition-colors ${
        active ? 'bg-active text-fg' : 'text-dim hover:text-fg'
      }`}
    >
      {label}
    </button>
  );
}

export function VoiceInkDrawer({
  settings,
  onAction,
}: {
  readonly settings: VoiceHudSettings;
  readonly onAction: (action: VoiceHudAction) => void;
}): ReactNode {
  return (
    <section
      data-testid="voice-hud-ink-drawer"
      aria-label="屏幕画笔与字幕"
      className="pointer-events-auto flex h-[80px] w-full max-w-[360px] shrink-0 flex-col justify-between rounded-md border border-line bg-panel px-2 py-1.5 text-fg"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Switch
          checked={settings.inkEnabled}
          label="在屏幕上画画"
          testId="voice-hud-draw-toggle"
          onClick={() => onAction({ type: 'toggle-draw' })}
        />
        <div className="flex shrink-0 items-center rounded-full border border-line bg-canvas p-0.5" role="group" aria-label="画笔工具">
          <ToolButton tool="pen" label="细笔" active={settings.inkTool === 'pen'} onSelect={(tool) => onAction({ type: 'set-ink-tool', tool })} />
          <ToolButton tool="marker" label="马克笔" active={settings.inkTool === 'marker'} onSelect={(tool) => onAction({ type: 'set-ink-tool', tool })} />
        </div>
        <div className="flex min-w-0 items-center gap-0.5" role="group" aria-label="画笔颜色">
          {INK_PALETTE.map((color) => {
            const selected = settings.inkColor === color.id;
            return (
              <button
                key={color.id}
                type="button"
                data-testid={`voice-hud-color-${color.id}`}
                aria-label={`颜色：${color.label}`}
                aria-pressed={selected}
                title={color.label}
                onClick={() => onAction({ type: 'set-ink-color', color: color.id })}
                className={`size-4 shrink-0 rounded-full border ${
                  selected ? 'border-brand outline outline-2 outline-offset-1 outline-brand' : 'border-line/80'
                }`}
                style={{ backgroundColor: color.value }}
              />
            );
          })}
        </div>
      </div>

      <div className="flex min-w-0 items-center gap-2 border-t border-line pt-1.5">
        <Switch
          checked={settings.captions}
          label="回复转字幕"
          testId="voice-hud-captions-toggle"
          onClick={() => onAction({ type: 'toggle-captions' })}
        />
        <Switch
          checked={settings.bubbleEnabled}
          label="对话气泡"
          testId="voice-hud-bubble-toggle"
          onClick={() => onAction({ type: 'toggle-bubble' })}
        />
        <span className="flex-1" />
        <button
          type="button"
          data-testid="voice-hud-clear-ink"
          aria-label="清除画笔"
          title={settings.hasInk ? '清除屏幕上的画笔' : '没有可清除的画笔'}
          disabled={!settings.hasInk}
          onClick={() => onAction({ type: 'clear-ink' })}
          className="flex h-6 shrink-0 items-center gap-1 rounded-sm border border-line px-1.5 text-[10px] text-dim hover:bg-raised hover:text-fg disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
        >
          <Eraser className="size-3" />
          清除画笔
        </button>
      </div>
    </section>
  );
}
