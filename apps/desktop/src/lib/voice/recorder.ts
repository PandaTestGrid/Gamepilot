/** 浏览器麦克风采集：按住说话期间收集 PCM，结束编码为 WAV（不落盘）。 */

import { VoiceActivityDetector, frameDbfs } from '@/lib/voice/vad';
import {
  SILENCE_DBFS,
  VOICE_SAMPLE_RATE,
  bytesToBase64,
  concatFloat32,
  encodeWavPcm16,
  resampleLinear,
  trimSilence,
} from '@/lib/voice/wav';

export interface VoiceRecording {
  readonly wavBase64: string;
  /** 去掉首尾静音后的说话时长 */
  readonly durationMs: number;
  /** 是否检测到说话（全静音时上层不必调用识别服务） */
  readonly hasSpeech: boolean;
  /** 在提前快照之后是否又说了话（有则提前转写作废） */
  readonly speechAfterSnapshot: boolean;
  readonly sampleRate: number;
}

export interface VoiceRecorder {
  readonly stop: () => Promise<VoiceRecording>;
  /** 提前转写用：取当前已录到的音频，不停止录音 */
  readonly snapshot: () => Promise<VoiceRecording>;
  /** 实时输入频谱；复用这次录音的 AudioContext，不再申请第二路麦克风。 */
  readonly analyser: AnalyserNode | null;
  readonly cancel: () => void;
}

export interface VoiceRecorderOptions {
  /** 说完一段、静音超过 pauseMs 时回调一次（用于提前转写） */
  readonly onPause?: () => void;
  readonly pauseMs?: number;
  /** 连续语音：说完静音超过 silenceEndMs 时回调一次（自动结束这一句） */
  readonly onSilenceEnd?: () => void;
  readonly silenceEndMs?: number;
  /** 实时字幕：送入已重采样到 16 kHz 的音频块，不额外占用第二路麦克风 */
  readonly onAudio?: (samples: Float32Array, sampleRate: number) => void;
  /** Continuous recognition consumes samples directly; do not retain a full call as a WAV. */
  readonly streamOnly?: boolean;
}

type AudioContextCtor = typeof AudioContext;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const legacy = (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
  return window.AudioContext ?? legacy ?? null;
}

export function voiceCaptureSupported(): boolean {
  const media =
    typeof navigator === 'undefined'
      ? null
      : (navigator as unknown as { mediaDevices?: { getUserMedia?: unknown } }).mediaDevices;
  return Boolean(media && typeof media.getUserMedia === 'function' && audioContextCtor());
}

function describeMicError(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return '没有麦克风权限：在系统设置里允许 GamePilot 使用麦克风';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '没有找到麦克风';
  }
  return error instanceof Error ? error.message : String(error);
}

export async function startVoiceRecording(options: VoiceRecorderOptions = {}): Promise<VoiceRecorder> {
  if (!voiceCaptureSupported()) {
    throw new Error('当前环境不支持麦克风采集');
  }
  const Ctor = audioContextCtor();
  if (!Ctor) {
    throw new Error('当前环境不支持麦克风采集');
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
  } catch (error) {
    throw new Error(describeMicError(error), { cause: error });
  }
  let context: AudioContext;
  try {
    context = new Ctor({ sampleRate: VOICE_SAMPLE_RATE });
  } catch {
    context = new Ctor();
  }
  try {
    await context.resume();
  } catch {
    // 某些 WebView 不需要/不允许显式 resume；采集是否成功由是否收到音频判断
  }
  const sourceRate = context.sampleRate;
  const pauseMs = options.pauseMs ?? 250;
  const silenceEndMs = options.silenceEndMs ?? 900;
  const detector = new VoiceActivityDetector({
    thresholdDbfs: SILENCE_DBFS,
    minSpeechMs: 150,
    ...(options.onPause ? { pauseMs } : {}),
    ...(options.onSilenceEnd ? { silenceEndMs } : {}),
  });
  const chunks: Float32Array[] = [];
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(1024, 1, 1);
  const analyser = context.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.8;
  const mute = context.createGain();
  mute.gain.value = 0;
  processor.onaudioprocess = (event) => {
    const data = new Float32Array(event.inputBuffer.getChannelData(0));
    if (!options.streamOnly) chunks.push(data);
    if (options.onAudio) {
      queueMicrotask(() => {
        options.onAudio?.(resampleLinear(data, sourceRate, VOICE_SAMPLE_RATE), VOICE_SAMPLE_RATE);
      });
    }
    const frame = detector.push(frameDbfs(data), (data.length / sourceRate) * 1000);
    if (frame.pause) {
      queueMicrotask(() => options.onPause?.());
    }
    if (frame.silenceEnd) {
      queueMicrotask(() => options.onSilenceEnd?.());
    }
  };
  source.connect(processor);
  source.connect(analyser);
  processor.connect(mute);
  analyser.connect(mute);
  mute.connect(context.destination);

  let finished = false;
  let cancelled = false;
  const cleanup = async (): Promise<void> => {
    processor.onaudioprocess = null;
    try {
      source.disconnect();
      processor.disconnect();
      analyser.disconnect();
      mute.disconnect();
    } catch {
      // 已断开时忽略
    }
    for (const track of stream.getTracks()) {
      track.stop();
    }
    try {
      await context.close();
    } catch {
      // 关闭失败不影响已采集的数据
    }
  };

  const encode = (): VoiceRecording => {
    const samples = concatFloat32(chunks);
    const trimmed = trimSilence(samples, sourceRate);
    if (!detector.hasSpeech || !trimmed.hasSpeech) {
      return {
        wavBase64: '',
        durationMs: 0,
        hasSpeech: false,
        speechAfterSnapshot: detector.speechAfterSnapshot,
        sampleRate: VOICE_SAMPLE_RATE,
      };
    }
    const resampled = resampleLinear(trimmed.samples, sourceRate, VOICE_SAMPLE_RATE);
    const wav = encodeWavPcm16(resampled, VOICE_SAMPLE_RATE);
    return {
      wavBase64: bytesToBase64(wav),
      durationMs: Math.round((trimmed.samples.length / sourceRate) * 1000),
      hasSpeech: true,
      speechAfterSnapshot: detector.speechAfterSnapshot,
      sampleRate: VOICE_SAMPLE_RATE,
    };
  };

  return {
    analyser,
    snapshot: () => {
      if (cancelled) {
        return Promise.reject(new Error('录音已取消'));
      }
      if (finished) {
        return Promise.reject(new Error('录音已结束'));
      }
      return Promise.resolve(encode());
    },
    stop: async () => {
      if (cancelled) {
        throw new Error('录音已取消');
      }
      if (finished) {
        throw new Error('录音已结束');
      }
      finished = true;
      await cleanup();
      return encode();
    },
    cancel: () => {
      if (finished) {
        return;
      }
      cancelled = true;
      finished = true;
      void cleanup();
    },
  };
}
