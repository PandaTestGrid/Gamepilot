/** Settings → Voice: protocol/API card, speech-recognition card, and the apply footer. */
import { useState, type ReactNode } from 'react';

import { VoiceProtocolSettings } from '@/layout/settings/VoiceProtocolSettings';
import { VoiceRecognitionSettings } from '@/layout/settings/VoiceRecognitionSettings';
import { resolveVoiceConfig } from '@/lib/voice/config';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useVoiceModelStore } from '@/stores/voiceModel.store';
import { useVoiceStore } from '@/stores/voice.store';

interface ApplyStatus {
  readonly kind: 'saved' | 'error';
  readonly text: string;
}

export function VoiceSettings(): ReactNode {
  const protocol = useVoiceModelStore((state) => state.protocol);
  const [status, setStatus] = useState<ApplyStatus | null>(null);

  const apply = (): void => {
    if (protocol === 'http') {
      const model = useAiModelsStore.getState().active();
      if (!model || !model.baseUrl.trim() || !model.model.trim()) {
        setStatus({ kind: 'error', text: 'HTTP LLM 需要 API Base URL 和视觉模型' });
        return;
      }
      const resolved = resolveVoiceConfig(useVoiceStore.getState(), model);
      if (!resolved.ok) {
        setStatus({ kind: 'error', text: resolved.error });
        return;
      }
    } else {
      const live = useLiveVideoStore.getState();
      if (!live.baseUrl.trim() || !live.model.trim()) {
        setStatus({ kind: 'error', text: '实时模型需要 API Base URL 和模型' });
        return;
      }
    }
    useVoiceModelStore.getState().setProtocol(protocol);
    setStatus({ kind: 'saved', text: '已保存并应用' });
  };

  return (
    <div className="space-y-3">
      <VoiceProtocolSettings />
      <VoiceRecognitionSettings />
      <div className="flex items-center justify-between gap-2">
        <span
          data-testid="voice-apply-status"
          className={status?.kind === 'error' ? 'text-badge text-failed' : 'text-badge text-brand'}
        >
          {status?.text ?? '已保存并应用'}
        </span>
        <button
          type="button"
          data-testid="voice-save-apply"
          onClick={apply}
          className="h-6 shrink-0 rounded-sm bg-brand px-2.5 text-badge text-canvas hover:opacity-90"
        >
          保存并应用
        </button>
      </div>
    </div>
  );
}
