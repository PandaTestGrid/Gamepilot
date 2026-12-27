/** The fast/slow execution mode is independent from HTTP vs realtime transport. */
import type { ReactNode } from 'react';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useHttpAutomationStore } from '@/stores/httpAutomation.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useVoiceModelStore } from '@/stores/voiceModel.store';

export function VoiceBrainModeSettings(): ReactNode {
  const enabled = useDualBrainStore((state) => state.enabled);
  const setEnabled = useDualBrainStore((state) => state.setEnabled);
  const liveActive = useLiveVideoStore((state) => state.active);
  const httpActive = useHttpAutomationStore((state) => state.active);
  const http = useVoiceModelStore((state) => state.protocol === 'http');
  const liveModel = useLiveVideoStore((state) => state.model);
  const model = useAiModelsStore((state) => state.models.find((item) => item.id === state.activeId) ?? state.models[0]);
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
      <span className="text-badge text-dim">快慢脑</span>
      <label className="flex min-h-6 items-center justify-between gap-2 rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg">
        <span className="min-w-0 truncate" title={`快脑：${http ? model?.model ?? '未配置' : liveModel} · 慢脑：${model?.model ?? '未配置'}`}>
          {http ? 'HTTP 单工' : '实时双工'}
        </span>
        <input type="checkbox" aria-label="启用快慢脑" data-testid="dual-brain-toggle" checked={enabled}
          disabled={liveActive || httpActive} onChange={(event) => setEnabled(event.target.checked)}
          className="size-3.5 accent-[var(--color-brand)]" />
      </label>
    </div>
  );
}
