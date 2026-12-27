/** Low-level microphone and playback transport for realtime duplex sessions. */
import { concatFloat32, resampleLinear } from '@/lib/voice/wav';

const INPUT_RATE = 16_000;
const CHUNK_SAMPLES = 16_000; // SDK video Units are normally one second of 16 kHz mono Float32 PCM.

type AudioContextCtor = typeof AudioContext;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const legacy = (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
  return window.AudioContext ?? legacy ?? null;
}

export interface LiveDuplexMedia {
  readonly analyser: AnalyserNode;
  readonly outputAnalyser?: AnalyserNode;
  readonly playPcm: (pcm: Uint8Array, sampleRate: number, encoding?: 'float32le' | 'pcm16le') => void;
  readonly interruptOutput: () => void;
  readonly stop: () => void;
}

function float32ToBytes(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 4);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index] ?? 0));
    view.setFloat32(index * 4, sample, true);
  }
  return bytes;
}

export function float32ToBase64(samples: Float32Array): string {
  const bytes = float32ToBytes(samples);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

export function pcmBytesToFloat32(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const count = Math.floor(bytes.byteLength / 4);
  const out = new Float32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let index = 0; index < count; index += 1) {
    out[index] = view.getFloat32(index * 4, true);
  }
  return out;
}

export function pcm16leBytesToFloat32(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const count = Math.floor(bytes.byteLength / 2);
  const out = new Float32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let index = 0; index < count; index += 1) {
    const sample = view.getInt16(index * 2, true);
    out[index] = sample < 0 ? sample / 32768 : sample / 32767;
  }
  return out;
}

export function base64ToPcmFloat32(encoded: string): Float32Array {
  return pcmBytesToFloat32(base64ToPcmBytes(encoded));
}

export function base64ToPcmBytes(encoded: string): Uint8Array {
  const raw = encoded.includes(',') ? encoded.slice(encoded.indexOf(',') + 1) : encoded;
  const binary = atob(raw);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function describeMicError(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return '没有麦克风权限：在系统设置里允许 GamePilot 使用麦克风';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return '没有找到麦克风';
  return error instanceof Error ? error.message : String(error);
}

export async function openLiveDuplexMedia(
  onChunk: (audioBase64: string) => void,
  onInputAudio?: (samples: Float32Array, sampleRate: number) => void,
  chunkSamples: 2048 | 16000 = CHUNK_SAMPLES,
  listen = true,
): Promise<LiveDuplexMedia> {
  const Ctor = audioContextCtor();
  if (!Ctor || (listen && !navigator.mediaDevices?.getUserMedia)) throw new Error('当前环境不支持实时麦克风采集');
  let stream: MediaStream | undefined;
  try {
    if (listen) stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false },
    });
  } catch (error) {
    throw new Error(describeMicError(error), { cause: error });
  }
  let context: AudioContext;
  try {
    context = new Ctor({ sampleRate: INPUT_RATE });
  } catch {
    context = new Ctor();
  }
  try {
    await context.resume();
  } catch {
    // WebView 可能无需显式 resume；是否工作仍以后续采集为准。
  }
  const source = stream ? context.createMediaStreamSource(stream) : null;
  const analyser = context.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.8;
  const outputAnalyser = context.createAnalyser();
  outputAnalyser.fftSize = 512;
  outputAnalyser.smoothingTimeConstant = 0.5;
  const outputBus = context.createGain();
  outputBus.gain.value = 1;
  outputBus.connect(context.destination);
  outputBus.connect(outputAnalyser);
  const processor = context.createScriptProcessor(2048, 1, 1);
  const mute = context.createGain();
  mute.gain.value = 0;
  let pending: Float32Array<ArrayBuffer> = new Float32Array(0);
  processor.onaudioprocess = (event) => {
    const input = new Float32Array(event.inputBuffer.getChannelData(0));
    const chunk: Float32Array<ArrayBuffer> =
      context.sampleRate === INPUT_RATE
        ? input
        : (resampleLinear(input, context.sampleRate, INPUT_RATE) as Float32Array<ArrayBuffer>);
    onInputAudio?.(chunk, INPUT_RATE);
    pending = concatFloat32([pending, chunk]) as Float32Array<ArrayBuffer>;
    while (pending.length >= chunkSamples) {
      const next = pending.slice(0, chunkSamples);
      pending = pending.slice(chunkSamples);
      onChunk(float32ToBase64(next));
    }
  };
  source?.connect(analyser);
  source?.connect(processor);
  // FC consumes text on audio units. A typed-only session needs a clock, not microphone access.
  const silence = !source && chunkSamples === CHUNK_SAMPLES ? float32ToBase64(new Float32Array(CHUNK_SAMPLES)) : null;
  const pulse = silence ? setInterval(() => onChunk(silence), 1000) : null;
  analyser.connect(mute);
  processor.connect(mute);
  mute.connect(context.destination);

  const playing = new Set<AudioBufferSourceNode>();
  let nextPlaybackAt = 0;
  let stopped = false;
  const interruptOutput = (): void => {
    for (const item of playing) {
      try {
        item.stop();
      } catch {
        // 节点已经结束时忽略。
      }
    }
    playing.clear();
    nextPlaybackAt = 0;
  };
  const playPcm = (
    pcm: Uint8Array,
    sampleRate: number,
    encoding: 'float32le' | 'pcm16le' = 'float32le',
  ): void => {
    if (stopped) return;
    const samples = encoding === 'pcm16le' ? pcm16leBytesToFloat32(pcm) : pcmBytesToFloat32(pcm);
    if (samples.length === 0) return;
    const buffer = context.createBuffer(1, samples.length, Math.max(8_000, sampleRate));
    buffer.copyToChannel(samples, 0);
    const node = context.createBufferSource();
    node.buffer = buffer;
    node.connect(outputBus);
    const startsAt = Math.max(context.currentTime + 0.015, nextPlaybackAt);
    nextPlaybackAt = startsAt + buffer.duration;
    playing.add(node);
    node.onended = () => playing.delete(node);
    node.start(startsAt);
  };
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    if (pulse !== null) clearInterval(pulse);
    processor.onaudioprocess = null;
    interruptOutput();
    try {
      source?.disconnect();
      analyser.disconnect();
      outputBus.disconnect();
      outputAnalyser.disconnect();
      processor.disconnect();
      mute.disconnect();
    } catch {
      // 连接已断开时忽略。
    }
    for (const track of stream?.getTracks() ?? []) track.stop();
    void context.close().catch(() => undefined);
  };
  return { analyser, outputAnalyser, playPcm, interruptOutput, stop };
}
