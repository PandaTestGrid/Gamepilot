/** Play a recorded WAV back at a higher pitch for Talking-Tom-style repeat mode. */

export const REPEAT_PITCH = 1.32;

export interface VoiceRepeatPlayback {
  readonly analyser: AnalyserNode;
  readonly done: Promise<void>;
  stop(): void;
}

type AudioContextCtor = typeof AudioContext;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const legacy = (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
  return window.AudioContext ?? legacy ?? null;
}

export function base64ToArrayBuffer(encoded: string): ArrayBuffer {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

export async function playRepeatedVoice(
  wavBase64: string,
  pitch = REPEAT_PITCH,
): Promise<VoiceRepeatPlayback> {
  const Ctor = audioContextCtor();
  if (!Ctor) throw new Error('当前环境不支持音频播放');
  const context = new Ctor();
  try {
    await context.resume();
  } catch {
    // Some WebViews start audio on the first source without an explicit resume.
  }
  try {
    const buffer = await context.decodeAudioData(base64ToArrayBuffer(wavBase64));
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = Math.max(0.5, Math.min(2, pitch));
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.5;
    source.connect(analyser);
    analyser.connect(context.destination);

    let finished = false;
    let stopRequested = false;
    let resolveDone: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const finish = (): void => {
      if (finished) return;
      finished = true;
      try {
        source.disconnect();
        analyser.disconnect();
      } catch {
        // Already detached after playback ended.
      }
      void context.close().catch(() => undefined);
      resolveDone();
    };
    source.onended = finish;
    source.start();
    return {
      analyser,
      done,
      stop: () => {
        if (stopRequested || finished) return;
        stopRequested = true;
        try {
          source.stop();
        } catch {
          finish();
        }
      },
    };
  } catch (error) {
    await context.close().catch(() => undefined);
    throw error instanceof Error ? error : new Error(String(error));
  }
}
