/** Procedural expression and motion layer for the bundled Tororo cat model. */
import type { AvatarPhase } from './types';

export type CatZone = 'head' | 'belly' | 'tail' | 'paw';

export interface CatReaction {
  readonly zone: CatZone;
  readonly startedAtMs: number;
}

export interface CatGaze {
  readonly x: number;
  readonly y: number;
  readonly active: boolean;
}

export interface CatPerformanceInput {
  readonly phase: AvatarPhase;
  readonly nowMs: number;
  readonly mouth: number;
  readonly gaze: CatGaze;
  readonly reaction: CatReaction | null;
}

export interface CatPerformanceFrame {
  /** Absolute parameter values applied after the Live2D motion update. */
  readonly params: Readonly<Record<string, number>>;
  /** Offsets added to the value produced by the active motion. */
  readonly additions: Readonly<Record<string, number>>;
}

export const CAT_REACTION_MS: Readonly<Record<CatZone, number>> = {
  head: 1500,
  belly: 1300,
  tail: 1400,
  paw: 1300,
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

/** Classify a press inside the square avatar slot. Coordinates are 0..1 from top-left. */
export function catReactionZone(x: number, y: number): CatZone {
  const nx = clamp01(x);
  const ny = clamp01(y);
  if (ny < 0.47) return 'head';
  if (nx < 0.3) return 'tail';
  if (nx > 0.7) return 'paw';
  return 'belly';
}

interface CatLook {
  readonly mouthOpen: number;
  readonly mouthForm: number;
  readonly tongue: number;
  readonly eyeForm: number;
  readonly eyeOpen: number | null;
  readonly ear: number;
  readonly tail: number;
  readonly tailAngry: number;
  readonly bigFace: number;
  readonly angleZ: number;
  readonly angleX: number;
  readonly angleY: number;
}

function phaseLook(phase: AvatarPhase, nowMs: number, inputMouth: number): CatLook {
  const t = nowMs / 1000;
  const mouthOpen = clamp01(inputMouth);
  const neutral: CatLook = {
    mouthOpen,
    mouthForm: 0.15,
    tongue: 0,
    eyeForm: -0.15,
    eyeOpen: null,
    ear: 0.05 * Math.sin(t * 2.2),
    tail: 0.3 + 0.14 * Math.sin(t * 1.8),
    tailAngry: 0,
    bigFace: 0.04 + 0.04 * Math.sin(t * 1.2),
    angleZ: 2.2 * Math.sin(t * 0.9),
    angleX: 0,
    angleY: 0,
  };
  switch (phase) {
    case 'connecting':
      return { ...neutral, eyeForm: -0.85, ear: 0.12 * Math.sin(t * 9), tail: 0.5 + 0.18 * Math.sin(t * 5), bigFace: 0.24, angleZ: 4 * Math.sin(t * 2.2), angleX: 3.5 * Math.sin(t * 1.8), mouthForm: 0.2 };
    case 'queued':
      return { ...neutral, eyeForm: -0.45, ear: 0.06 * Math.sin(t * 3), tail: 0.34 + 0.12 * Math.sin(t * 2), bigFace: 0.06, angleZ: 2 * Math.sin(t * 1.1) };
    case 'listening':
      return { ...neutral, eyeForm: -0.85, ear: 0.16 * Math.sin(t * 11), tail: 0.56 + 0.22 * Math.sin(t * 6), bigFace: 0.28 + 0.04 * Math.sin(t * 3), angleZ: 4.5 + 2.5 * Math.sin(t * 1.6), angleX: 1.5 * Math.sin(t * 1.1), mouthForm: 0.35 };
    case 'speaking':
      return { ...neutral, eyeForm: -0.5, ear: 0.11 * Math.sin(t * 13) * (0.5 + mouthOpen), tail: 0.45 + 0.4 * mouthOpen + 0.12 * Math.sin(t * 9), bigFace: 0.12 + 0.22 * mouthOpen, angleZ: 3 * Math.sin(t * 5.2) * (0.35 + mouthOpen), mouthForm: 0.9 };
    case 'acting':
      return { ...neutral, eyeForm: 0.42, eyeOpen: 0.92, ear: 0.14 + 0.05 * Math.sin(t * 4), tail: 0.42 + 0.08 * Math.sin(t * 3), tailAngry: 0.22, bigFace: 0.04, angleZ: -2 + 1.5 * Math.sin(t * 2.8), mouthForm: 0 };
    case 'error':
      return { ...neutral, mouthOpen: 0, mouthForm: 2, eyeForm: 0.55, eyeOpen: 0.68, ear: -0.72 + 0.04 * Math.sin(t * 3), tail: 0.06, bigFace: 0, angleZ: -4, angleY: -4 };
    case 'idle':
    default: {
      const cycle = nowMs % 9200;
      if (cycle > 8050 && cycle < 8600) {
        const blep = Math.max(0, Math.sin((Math.PI * (cycle - 8050)) / 550));
        return { ...neutral, mouthForm: 1, tongue: 0.9 * blep };
      }
      return neutral;
    }
  }
}

export function catPerformance(input: CatPerformanceInput): CatPerformanceFrame {
  const t = input.nowMs / 1000;
  const phase = input.phase;
  let {
    mouthOpen, mouthForm, tongue, eyeForm, eyeOpen, ear, tail, tailAngry, bigFace, angleZ, angleX, angleY,
  } = phaseLook(phase, input.nowMs, input.mouth);

  if (input.gaze.active) {
    angleX += input.gaze.x * 4;
    angleY += input.gaze.y * 3;
  } else if (phase === 'idle' || phase === 'queued') {
    angleX += 1.6 * Math.sin(t * 0.6);
  }
  const eyeX = input.gaze.active
    ? clamp(input.gaze.x * 0.85, -0.85, 0.85)
    : phase === 'idle' || phase === 'queued'
      ? 0.22 * Math.sin(t * 0.7)
      : 0.12 * Math.sin(t * 1.4);
  const eyeY = input.gaze.active ? clamp(input.gaze.y * 0.85, -0.85, 0.85) : 0.08 * Math.sin(t * 0.9);

  if (input.reaction) {
    const { zone, startedAtMs } = input.reaction;
    const duration = CAT_REACTION_MS[zone];
    const elapsed = input.nowMs - startedAtMs;
    if (elapsed >= 0 && elapsed < duration) {
      const progress = elapsed / duration;
      const envelope = Math.sin(Math.PI * progress);
      const beat = Math.sin(t * 16) * envelope;
      tailAngry = 0;
      switch (zone) {
        case 'head':
          eyeOpen = progress > 0.08 && progress < 0.86 ? 0 : null;
          eyeForm = progress > 0.08 && progress < 0.86 ? -0.6 : eyeForm;
          bigFace = 0.28 + 0.55 * envelope;
          ear = -0.08 + 0.3 * beat;
          tail = 0.56 + 0.34 * Math.sin(t * 11) * envelope + 0.1;
          angleZ += 5 * Math.sin(t * 6.5) * envelope;
          mouthForm = 1;
          mouthOpen = 0;
          tongue = progress > 0.42 && progress < 0.74 ? 0.9 * envelope : 0;
          break;
        case 'belly':
          eyeOpen = 1;
          eyeForm = -1;
          bigFace = 0.05 + 0.95 * envelope;
          ear = -0.12 + 0.25 * beat;
          tail = 0.6 + 0.35 * Math.sin(t * 12) * envelope;
          mouthForm = 1;
          mouthOpen = 0.18 + 0.38 * envelope;
          tongue = progress > 0.3 ? 0.9 * envelope : 0;
          angleZ += 4 * Math.sin(t * 10) * envelope;
          break;
        case 'tail':
          eyeOpen = 0.68;
          eyeForm = 0.7;
          ear = -0.8 + 0.12 * Math.sin(t * 20) * envelope;
          tail = 0.7;
          tailAngry = 0.15 + 0.75 * envelope;
          bigFace = 0;
          mouthForm = 2;
          mouthOpen = 0;
          tongue = 0;
          angleZ += 8 * Math.sin(t * 18) * envelope;
          angleX += 3 * Math.sin(t * 14) * envelope;
          break;
        case 'paw':
          eyeForm = -0.65;
          bigFace = 0.16 + 0.25 * envelope;
          ear = 0.12 + 0.25 * beat;
          tail = 0.68 + 0.2 * Math.sin(t * 10) * envelope;
          mouthForm = 1;
          mouthOpen = 0;
          tongue = progress > 0.25 && progress < 0.8 ? 0.75 * envelope : 0;
          angleZ += 4 * Math.sin(t * 7) * envelope;
          break;
      }
    }
  }

  const params: Record<string, number> = {
    PARAM_EYE_FORM: clamp(eyeForm, -1, 1),
    PARAM_MOUTH_FORM: clamp(mouthForm, 0, 2),
    PARAM_MOUTH_OPEN_Y: clamp01(mouthOpen),
    PARAM_TONGUE: clamp01(tongue),
    PARAM_BIG_FACE: clamp01(bigFace),
    PARAM_EAR_L: clamp(ear, -1, 1),
    PARAM_EAR_R: clamp(ear, -1, 1),
    PARAM_TAIL: clamp01(tail),
    PARAM_TAIL_ANGRY: clamp01(tailAngry),
    PARAM_EYE_BALL_X: clamp(eyeX, -1, 1),
    PARAM_EYE_BALL_Y: clamp(eyeY, -1, 1),
  };
  if (eyeOpen !== null) {
    params.PARAM_EYE_L_OPEN = clamp01(eyeOpen);
    params.PARAM_EYE_R_OPEN = clamp01(eyeOpen);
  }

  return {
    params,
    additions: {
      PARAM_ANGLE_Z: clamp(angleZ, -30, 30),
      PARAM_ANGLE_X: clamp(angleX, -30, 30),
      PARAM_ANGLE_Y: clamp(angleY, -30, 30),
    },
  };
}
