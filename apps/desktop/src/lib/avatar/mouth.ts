/** Turn playback samples into a smoothed 0..1 mouth opening. */

const FLOOR_DB = -46;
const CEILING_DB = -16;
const ATTACK_MS = 35;
const RELEASE_MS = 150;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** RMS-based target for AnalyserNode time-domain samples. */
export function mouthTargetFromSamples(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index] ?? 0;
    sum += sample * sample;
  }
  const rms = Math.sqrt(sum / samples.length);
  if (rms <= 0) return 0;
  const db = 20 * Math.log10(rms);
  if (db <= FLOOR_DB) return 0;
  return clamp01((db - FLOOR_DB) / (CEILING_DB - FLOOR_DB));
}

/** Short attack, slower release so brief gaps between syllables do not chatter. */
export function nextMouthLevel(current: number, target: number, elapsedMs: number): number {
  const from = clamp01(current);
  const to = clamp01(target);
  if (elapsedMs <= 0) return from;
  const tau = to > from ? ATTACK_MS : RELEASE_MS;
  const alpha = 1 - Math.exp(-elapsedMs / tau);
  return clamp01(from + (to - from) * alpha);
}

/** Fallback flap when a speaking state has no playback analyser (for example a preview). */
export function syntheticMouthTarget(nowMs: number): number {
  const phase = (nowMs % 520) / 520;
  const syllable = Math.max(0, Math.sin(Math.PI * phase));
  const flutter = 0.75 + 0.25 * Math.sin(nowMs / 85);
  return clamp01(0.16 + 0.52 * syllable * flutter);
}
