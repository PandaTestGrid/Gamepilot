/** Protocol chooses the control loop. Agent is an explicit alternative, not an automatic fallback. */
import type { ReactNode } from 'react';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useHttpAutomationStore } from '@/stores/httpAutomation.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useVoiceModelStore } from '@/stores/voiceModel.store';
import { SegmentedChoice } from './SegmentedChoice';

export function VoiceBrainModeSettings(): ReactNode {
  const direct = useDualBrainStore((state) => state.enabled);
  const setDirect = useDualBrainStore((state) => state.setEnabled);
  const live = useLiveVideoStore((state) => state.active);
  const http = useHttpAutomationStore((state) => state.active);
  const simplex = useVoiceModelStore((state) => state.protocol === 'http');
  const disabled = live || http;
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
      <span className="text-badge text-dim">工作模式</span>
      <SegmentedChoice label="工作模式" value={direct ? 'direct' : 'agent'} options={[
        { value: 'direct', label: simplex ? '单工 · 快执行与复核' : '双工 · 实时直控', testId: 'voice-direct', disabled },
        { value: 'agent', label: '后台 Agent', testId: 'voice-agent', disabled },
      ]} onChange={(value) => setDirect(value === 'direct')} />
    </div>
  );
}
