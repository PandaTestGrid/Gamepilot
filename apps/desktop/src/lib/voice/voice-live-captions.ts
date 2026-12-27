/** Turn recorded microphone chunks into a growing live transcript for the composer. */
import { aiStt } from '@/lib/rpc';

import type { ResolvedVoiceConfig } from './config';
import { LiveInputTranscript } from './live-input-transcription';
import { cleanTranscript } from './transcript';
import { bytesToBase64, encodeWavPcm16 } from './wav';

export interface VoiceLiveCaptionFeed {
  readonly observe: (samples: Float32Array, sampleRate: number) => void;
  readonly stop: () => void;
}

function appendText(prefix: string, text: string): string {
  const next = text.trim();
  if (!next) return prefix;
  return prefix ? `${prefix} ${next}` : next;
}

export function startVoiceLiveCaptions(
  config: ResolvedVoiceConfig,
  onText: (text: string) => void,
): VoiceLiveCaptionFeed {
  let committed = '';
  let displayed = '';
  const emit = (text: string): void => {
    if (text === displayed) return;
    displayed = text;
    onText(text);
  };
  const transcript = new LiveInputTranscript({
    activity: { thresholdDbfs: -45 },
    partialIntervalFrames: config.protocol === 'local' ? 16 : 32,
    recognize: async (samples, rate) => {
      const response = await aiStt({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        model: config.model,
        protocol: config.protocol,
        language: config.language,
        audioBase64: bytesToBase64(encodeWavPcm16(samples, rate)),
      });
      return cleanTranscript(response.text);
    },
    onUpdate: (caption) => {
      if (caption.final) {
        committed = appendText(committed, caption.text);
        emit(committed);
        return;
      }
      emit(appendText(committed, caption.text));
    },
  });
  return {
    observe: (samples, sampleRate) => transcript.observe(samples, sampleRate),
    stop: () => transcript.stop(),
  };
}
