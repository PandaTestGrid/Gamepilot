/** HTTP LLM phone call: the same call layout/avatar/subtitle/controls as the duplex call. */
import type { ReactNode } from 'react';

import type { LiveTranscriptEntry } from '@/lib/ai/live-transcript';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useHttpAutomationStore } from '@/stores/httpAutomation.store';
import type { LiveVideoPhase } from '@/stores/liveVideo.store';
import { AiCallAvatar } from './AiCallAvatar';
import { AiCallInstruction } from './AiCallInstruction';
import { AiCallShell } from './AiCallShell';
import { AiHttpCallControls } from './AiHttpCallControls';
import { AiLiveDualBrain } from './AiLiveDualBrain';
import { AiLiveTranscript } from './AiLiveTranscript';

export function AiHttpAutomationCall(): ReactNode {
  const state = useHttpAutomationStore();
  const model = useAiModelsStore((state) => state.models.find((item) => item.id === state.activeId)?.model ?? '');
  const paused = state.phase === 'paused';
  const phase: LiveVideoPhase = state.phase === 'error'
    ? 'error'
    : paused
      ? 'idle'
      : state.activity
        ? 'acting'
        : state.listening
          ? 'listening'
          : 'idle';
  const entries: LiveTranscriptEntry[] = state.transcript.map((entry, index) => ({
    id: `http-${index}`, role: entry.role, text: entry.text, final: true,
  }));
  if (state.listening && state.liveText.trim()) {
    entries.push({ id: 'http-live', role: 'user', text: state.liveText, final: false });
  }
  const issue = state.phase === 'error' ? state.feedback : null;

  return (
    <AiCallShell
      testId="ai-http-automation-call"
      activity={state.activity}
      feedback={issue ? null : state.feedback}
      statusLine={<AiLiveDualBrain />}
      avatar={<AiCallAvatar phase={phase} />}
      transcript={<AiLiveTranscript entries={entries} phase={phase} model={model} logLabel="电话对话记录" issue={issue} />}
      controls={<AiHttpCallControls phase={phase} />}
      composer={<AiCallInstruction submit={(text) => { state.submit(text); return true; }} />}
    />
  );
}
