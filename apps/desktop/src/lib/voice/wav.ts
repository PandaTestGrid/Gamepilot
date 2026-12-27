/** 语音输入：把浏览器采集的 Float32 PCM 编成 16k 单声道 16-bit WAV。 */

export const VOICE_SAMPLE_RATE = 16000;
export const SILENCE_DBFS = -45;

export function trimSilence(
  samples: Float32Array,
  sampleRate: number,
  options: { readonly thresholdDbfs?: number; readonly marginMs?: number } = {},
): { readonly samples: Float32Array; readonly hasSpeech: boolean } {
  if (samples.length === 0 || sampleRate <= 0) {
    return { samples: new Float32Array(0), hasSpeech: false };
  }
  const threshold = options.thresholdDbfs ?? SILENCE_DBFS;
  const windowSize = Math.max(1, Math.round(sampleRate * 0.03));
  let first = -1;
  let last = -1;
  for (let start = 0; start < samples.length; start += windowSize) {
    const end = Math.min(samples.length, start + windowSize);
    let sum = 0;
    for (let index = start; index < end; index += 1) {
      sum += samples[index]! * samples[index]!;
    }
    const rms = Math.sqrt(sum / Math.max(1, end - start));
    const dbfs = 20 * Math.log10(Math.max(rms, 1e-9));
    if (dbfs > threshold) {
      if (first < 0) first = start;
      last = end;
    }
  }
  if (first < 0) {
    return { samples: new Float32Array(0), hasSpeech: false };
  }
  const margin = Math.round(sampleRate * ((options.marginMs ?? 150) / 1000));
  const from = Math.max(0, first - margin);
  const to = Math.min(samples.length, last + margin);
  return { samples: samples.slice(from, to), hasSpeech: true };
}

export function concatFloat32(chunks: readonly Float32Array[]): Float32Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function resampleLinear(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (samples.length === 0) {
    return new Float32Array(0);
  }
  if (fromRate === toRate || fromRate <= 0 || toRate <= 0) {
    return samples;
  }
  const ratio = fromRate / toRate;
  const length = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    const position = index * ratio;
    const left = Math.floor(position);
    const right = Math.min(samples.length - 1, left + 1);
    const fraction = position - left;
    out[index] = samples[left]! * (1 - fraction) + samples[right]! * fraction;
  }
  return out;
}

export function encodeWavPcm16(samples: Float32Array, sampleRate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const writeText = (offset: number, text: string): void => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index));
    }
  };
  writeText(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (const sample of samples) {
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

