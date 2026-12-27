/** Hold-to-talk voice repeat controller: record microphone, then play back higher and faster. */
import { useCallback, useEffect, useRef, useState } from 'react';

import { startVoiceRecording, type VoiceRecorder } from '@/lib/voice/recorder';
import { playRepeatedVoice, type VoiceRepeatPlayback } from '@/lib/voice/voice-repeat';
import { useToastStore } from '@/stores/toast.store';

export type VoiceRepeatPhase = 'idle' | 'recording' | 'playing';

export interface VoiceRepeatController {
  readonly phase: VoiceRepeatPhase;
  readonly analyser: AnalyserNode | null;
  readonly start: () => void;
  readonly stop: () => void;
  readonly cancel: () => void;
}

function toast(message: string): void {
  useToastStore.getState().push(message);
}

export function useVoiceRepeat(): VoiceRepeatController {
  const [phase, setPhase] = useState<VoiceRepeatPhase>('idle');
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const phaseRef = useRef<VoiceRepeatPhase>('idle');
  const generationRef = useRef(0);
  const pressingRef = useRef(false);
  const recorderRef = useRef<VoiceRecorder | null>(null);
  const playbackRef = useRef<VoiceRepeatPlayback | null>(null);

  const updatePhase = useCallback((next: VoiceRepeatPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const stop = useCallback(() => {
    pressingRef.current = false;
    const recorder = recorderRef.current;
    if (!recorder) return;
    recorderRef.current = null;
    const generation = generationRef.current;
    void recorder
      .stop()
      .then(async (recording) => {
        if (generation !== generationRef.current) return;
        if (!recording.hasSpeech || !recording.wavBase64) {
          updatePhase('idle');
          toast('没听清，再说一次');
          return;
        }
        try {
          const playback = await playRepeatedVoice(recording.wavBase64);
          if (generation !== generationRef.current) {
            playback.stop();
            return;
          }
          playbackRef.current = playback;
          updatePhase('playing');
          setAnalyser(playback.analyser);
          await playback.done;
          if (generation !== generationRef.current) return;
          playbackRef.current = null;
          setAnalyser(null);
          updatePhase('idle');
        } catch (error) {
          if (generation !== generationRef.current) return;
          playbackRef.current = null;
          setAnalyser(null);
          updatePhase('idle');
          toast(error instanceof Error ? `复读失败：${error.message}` : '复读失败');
        }
      })
      .catch((error: unknown) => {
        if (generation !== generationRef.current) return;
        setAnalyser(null);
        updatePhase('idle');
        toast(error instanceof Error ? `录音失败：${error.message}` : '录音失败');
      });
  }, [updatePhase]);

  const cancel = useCallback(() => {
    pressingRef.current = false;
    generationRef.current += 1;
    const recorder = recorderRef.current;
    recorderRef.current = null;
    recorder?.cancel();
    const playback = playbackRef.current;
    playbackRef.current = null;
    playback?.stop();
    setAnalyser(null);
    updatePhase('idle');
  }, [updatePhase]);

  const start = useCallback(() => {
    if (phaseRef.current !== 'idle') return;
    pressingRef.current = true;
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    updatePhase('recording');
    setAnalyser(null);
    void startVoiceRecording()
      .then((recorder) => {
        if (generation !== generationRef.current) {
          recorder.cancel();
          return;
        }
        if (!pressingRef.current) {
          recorder.cancel();
          updatePhase('idle');
          return;
        }
        recorderRef.current = recorder;
      })
      .catch((error: unknown) => {
        if (generation !== generationRef.current) return;
        pressingRef.current = false;
        updatePhase('idle');
        toast(error instanceof Error ? error.message : '麦克风打开失败');
      });
  }, [updatePhase]);

  useEffect(
    () => () => {
      generationRef.current += 1;
      pressingRef.current = false;
      recorderRef.current?.cancel();
      recorderRef.current = null;
      playbackRef.current?.stop();
      playbackRef.current = null;
    },
    [],
  );

  return { phase, analyser, start, stop, cancel };
}
