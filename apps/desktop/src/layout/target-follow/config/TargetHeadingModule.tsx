import { useState } from 'react';
import { Compass, Settings2 } from 'lucide-react';
import { TARGET_CONFIG_BUTTON, TARGET_CONFIG_HEADER, TARGET_CONFIG_DISCLOSURE, TARGET_CONFIG_BODY } from './target-follow-config-style';
import { PerceptionCompass } from '../../perception/PerceptionCompass';
import { PerceptionPanel } from '../../perception/PerceptionPanel';
import { useFollowHeading } from '../../perception/use-follow-heading';
import type { PerceptionController } from '../../perception/use-perception';

export interface TargetHeadingModuleProps {
  readonly perception?: PerceptionController;
  readonly ready: boolean;
  readonly active: boolean;
  readonly onPickRoi?: () => void;
  readonly editingBlocked?: boolean;
}

/** Direction perception is independently enabled, never coupled to a target run. */
export function TargetHeadingModule({ perception, ready, active, onPickRoi, editingBlocked = false }: TargetHeadingModuleProps) {
  const [enabled, setEnabled] = useState(false);
  const sensing = enabled && active && ready && !editingBlocked;
  useFollowHeading(perception, sensing);
  const heading = active && ready && !editingBlocked && perception && !perception.dirty && !perception.error && !perception.editingFrame && perception.observation?.status === 'matched'
    ? perception.observation.selected?.angle ?? null : null;
  const hasSamples = perception?.profile?.targets.some(target => target.samples.length > 0);
  return <section aria-label="方向感知" className="min-w-0 border-b border-line bg-canvas text-badge">
    <header className={TARGET_CONFIG_HEADER}>
      <Compass size={16} aria-hidden="true" className="shrink-0 text-dim" />
      <h2 className="min-w-0 font-medium">方向感知</h2>
      <span role="status" className="ml-auto shrink-0 text-dim">{!enabled ? '未开启' : sensing ? '感知中' : '已暂停'}</span>
    </header>
    {hasSamples ? <div className={TARGET_CONFIG_BODY}>
      <button type="button" className={TARGET_CONFIG_BUTTON} aria-pressed={enabled} disabled={!ready || editingBlocked || !perception} onClick={() => setEnabled(value => !value)}>{enabled ? '停止方向感知' : '开启方向感知'}</button>
      {hasSamples ? <PerceptionCompass angle={heading} /> : null}
    </div> : null}
    {perception ? <details open={!hasSamples || undefined} className="border-t border-line">
      <summary className={TARGET_CONFIG_DISCLOSURE}><Settings2 size={14} aria-hidden="true" className="mr-1 inline-block align-text-bottom" />配置方向感知</summary>
      <PerceptionPanel perception={perception} connected={ready && !editingBlocked} onPickRoi={() => onPickRoi?.()} showCompass={false} />
    </details> : null}
  </section>;
}
