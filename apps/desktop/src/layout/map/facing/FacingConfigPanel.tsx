/** 地图画布左上角的「配置朝向感知」浮层；配置完成后收成罗盘，悬停或聚焦时展开。 */
import { X } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { VIEWPORT_TOOL_BUTTON } from '@/layout/shell/viewport-tool-style';
import { PerceptionCompass } from '@/layout/perception/PerceptionCompass';
import { PerceptionPanel } from '@/layout/perception/PerceptionPanel';
import type { PerceptionController } from '@/layout/perception/use-perception';
import { useNavigationStore } from '@/stores/navigation.store';

export function FacingConfigPanel({ perception, connected, onPickRoi, onClose }: {
  readonly perception: PerceptionController;
  readonly connected: boolean;
  readonly onPickRoi: () => void;
  readonly onClose: () => void;
}) {
  const compassFocus = useRef<HTMLDivElement>(null);
  const restoreCompassFocus = useRef(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const picking = useNavigationStore(state => state.roiPickActive);
  const referenceConfigured = Boolean(perception.profile?.targets.find(target => target.id === perception.profile?.activeTargetId)?.samples.length);
  const compactEligible = !picking && referenceConfigured && connected && !perception.editingFrame && !perception.capturing && !perception.saving && !perception.loading && !perception.dirty && !perception.error;
  const expanded = !compactEligible || hovered || focused;
  useLayoutEffect(() => {
    if (!expanded && restoreCompassFocus.current) {
      restoreCompassFocus.current = false;
      compassFocus.current?.focus();
      setFocused(false);
    }
  }, [expanded]);
  const compassAngle = connected && !perception.dirty && !perception.error && !perception.editingFrame && perception.observation?.status === 'matched' ? perception.observation.selected?.angle ?? null : null;
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  return <div role="region" aria-label="朝向感知配置" className={`absolute left-2 top-12 z-20 flex max-h-[calc(100%-64px)] ${expanded ? 'w-80' : 'w-48'} max-w-[calc(100%-16px)] flex-col overflow-hidden rounded-sm ${expanded ? 'border border-line bg-canvas' : ''}`}
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
    onFocusCapture={() => setFocused(true)} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
    onKeyDown={event => { if (event.key === 'Escape' && compactEligible) { event.preventDefault(); event.stopPropagation(); restoreCompassFocus.current = true; setHovered(false); setFocused(false); } }}
    onPointerDown={stop} onPointerUp={stop} onMouseDown={stop} onMouseUp={stop} onWheel={stop}>
    <div ref={compassFocus} tabIndex={compactEligible ? 0 : -1} aria-label="展开朝向配置" hidden={expanded} className="outline-none focus-visible:outline-1 focus-visible:outline-brand"><PerceptionCompass angle={compassAngle} /></div>
    <header hidden={!expanded} className={`${expanded ? 'flex' : 'hidden'} h-6 shrink-0 items-center gap-2 border-b border-line bg-raised px-2`}><h2 className="mr-auto text-badge font-medium text-fg">配置朝向感知</h2><button type="button" aria-label="关闭朝向感知" title="关闭朝向感知" className={VIEWPORT_TOOL_BUTTON} onClick={onClose}><X aria-hidden="true" /></button></header>
    <section data-panel="目标感知" hidden={!expanded} className={`${expanded ? 'flex' : 'hidden'} min-h-0 flex-col overflow-hidden`}><PerceptionPanel variant="floating" perception={perception} connected={connected} onPickRoi={onPickRoi} /></section>
  </div>;
}
