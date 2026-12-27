/** Tiny synthesized meows for pokes; no audio assets and no TTS. */
import type { CatZone } from '@/lib/avatar/cat-performance';

type AudioContextCtor = typeof AudioContext;

const CONTOURS: Readonly<Record<CatZone, { start: number; peak: number; end: number; seconds: number; wave: OscillatorType; volume: number }>> = {
  head: { start: 520, peak: 880, end: 650, seconds: 0.26, wave: 'triangle', volume: 0.055 },
  paw: { start: 560, peak: 920, end: 680, seconds: 0.24, wave: 'triangle', volume: 0.05 },
  belly: { start: 700, peak: 1100, end: 820, seconds: 0.22, wave: 'triangle', volume: 0.05 },
  tail: { start: 340, peak: 430, end: 250, seconds: 0.3, wave: 'sawtooth', volume: 0.035 },
};

let lastPlayedAt = 0;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const legacy = (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
  return window.AudioContext ?? legacy ?? null;
}

export function playCatMeow(zone: CatZone): boolean {
  const Ctor = audioContextCtor();
  if (!Ctor) return false;
  const now = Date.now();
  if (now - lastPlayedAt < 160) return false;
  lastPlayedAt = now;
  const contour = CONTOURS[zone];
  try {
    const context = new Ctor();
    void context.resume().catch(() => undefined);
    const at = context.currentTime + 0.01;
    const oscillator = context.createOscillator();
    oscillator.type = contour.wave;
    oscillator.frequency.setValueAtTime(contour.start, at);
    oscillator.frequency.exponentialRampToValueAtTime(contour.peak, at + contour.seconds * 0.35);
    oscillator.frequency.exponentialRampToValueAtTime(contour.end, at + contour.seconds);
    const filter = context.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = zone === 'tail' ? 720 : 1500;
    filter.Q.value = 1.1;
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(contour.volume, at + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + contour.seconds);
    oscillator.connect(filter);
    filter.connect(gain);
    gain.connect(context.destination);
    oscillator.start(at);
    oscillator.stop(at + contour.seconds + 0.02);
    oscillator.onended = () => {
      void context.close().catch(() => undefined);
    };
    return true;
  } catch {
    return false;
  }
}
