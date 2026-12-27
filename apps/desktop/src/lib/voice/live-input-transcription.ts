/** Turn the duplex microphone stream into local, live user captions. */
import { LOCAL_STT_MODEL } from '@/lib/voice/config';
import { aiStt } from '@/lib/rpc';
import { checkLiveCaptions, unavailableCaptionReason } from './live-caption-availability';
import { cleanTranscript } from './transcript';
import { VoiceActivityDetector, frameDbfs } from './vad';
import { bytesToBase64, concatFloat32, encodeWavPcm16 } from './wav';

export interface LiveInputCaption {
  readonly id: string;
  readonly text: string;
  readonly final: boolean;
}

interface ActivityOptions {
  readonly thresholdDbfs: number;
  readonly minSpeechMs: number;
  readonly silenceEndMs: number;
}

interface Options {
  readonly onUpdate: (caption: LiveInputCaption) => void;
  readonly onIssue?: (message: string | null) => void;
  readonly recognize?: (samples: Float32Array, sampleRate: number) => Promise<string>;
  readonly activity?: Partial<ActivityOptions>;
  readonly partialIntervalFrames?: number;
  readonly requireFinalRecognition?: boolean;
}

interface VoiceTurn {
  readonly id: string;
  text: string;
  finalizing: boolean;
  finished: boolean;
}

const RATE = 16_000;
const FRAME_SIZE = 320;
const PARTIAL_INTERVAL_FRAMES = 32;
const PREROLL_FRAMES = 12;
// Ignore short mechanical noises and quiet background sound before running speech recognition.
const ACTIVITY = { thresholdDbfs: -36, minSpeechMs: 160, silenceEndMs: 650 };

let instances = 0;

async function recognizeLocally(samples: Float32Array, rate: number): Promise<string> {
  const wav = encodeWavPcm16(samples, rate);
  const result = await aiStt({
    baseUrl: '',
    apiKey: '',
    model: LOCAL_STT_MODEL,
    protocol: 'local',
    language: '',
    audioBase64: bytesToBase64(wav),
  });
  return cleanTranscript(result.text);
}

export class LiveInputTranscript {
  private readonly prefix = `voice-${++instances}`;
  private readonly activity: ActivityOptions;
  private readonly partialIntervalFrames: number;
  private detector: VoiceActivityDetector;
  private preRoll: Float32Array[] = [];
  private utterance: Float32Array[] = [];
  private current: VoiceTurn | null = null;
  private turn = 0;
  private pending = new Float32Array(0);
  private stopped = false;
  private unavailable = false;
  private queue: Promise<void> = Promise.resolve();
  private readonly recognize: (samples: Float32Array, rate: number) => Promise<string>;

  constructor(private readonly options: Options) {
    this.activity = { ...ACTIVITY, ...options.activity };
    this.partialIntervalFrames = Math.max(
      1,
      Math.floor(options.partialIntervalFrames ?? PARTIAL_INTERVAL_FRAMES),
    );
    this.detector = new VoiceActivityDetector(this.activity);
    this.recognize = options.recognize ?? recognizeLocally;
    if (!options.recognize) {
      // Run in parallel with call setup; only caption requests wait for this check.
      this.queue = checkLiveCaptions().then((message) => {
        if (message && !this.stopped) this.disableLocal(message);
      }).catch(() => {
        // A missing status RPC does not prove recognition itself is unavailable.
      });
    }
  }

  observe(samples: Float32Array, sampleRate = RATE): void {
    if (this.stopped || this.unavailable || sampleRate !== RATE || samples.length === 0) return;
    const input = concatFloat32([this.pending, samples]);
    let offset = 0;
    while (offset + FRAME_SIZE <= input.length) {
      const frame = input.slice(offset, offset + FRAME_SIZE);
      offset += FRAME_SIZE;
      this.consume(frame);
    }
    this.pending = input.slice(offset);
  }

  /** A provider final can fill the microphone's existing slot, even if AI speech has started. */
  acceptProvider(text: string): void {
    const value = text.trim();
    if (!value || this.stopped) return;
    this.options.onIssue?.(null);
    const turn = this.current;
    this.current = null;
    this.utterance = [];
    if (turn && !turn.finished) {
      this.finish(turn, value);
      return;
    }
    const words = (raw: string) => raw.replace(/[\p{P}\s]/gu, '').toLowerCase();
    if (turn?.text && words(turn.text) === words(value)) return;
    this.options.onUpdate({ id: `${this.prefix}-${++this.turn}`, text: value, final: true });
  }

  private consume(frame: Float32Array): void {
    const result = this.detector.push(frameDbfs(frame), (FRAME_SIZE / RATE) * 1000);
    if (result.speechStarted) {
      this.current = { id: `${this.prefix}-${++this.turn}`, text: '', finalizing: false, finished: false };
      this.utterance = [...this.preRoll, frame];
      this.options.onUpdate({ id: this.current.id, text: '', final: false });
    } else if (this.utterance.length > 0) {
      this.utterance.push(frame);
    }
    this.preRoll.push(frame);
    if (this.preRoll.length > PREROLL_FRAMES) this.preRoll.shift();

    if (this.current && this.utterance.length >= this.partialIntervalFrames
        && this.utterance.length % this.partialIntervalFrames === 0) {
      this.enqueue(this.current, this.utterance, false);
    }
    if (result.silenceEnd) {
      if (this.current) this.enqueue(this.current, this.utterance, true);
      this.utterance = [];
      this.preRoll = [];
      this.detector = new VoiceActivityDetector(this.activity);
    }
  }

  private finish(turn: VoiceTurn, text = turn.text): void {
    if (turn.finished) return;
    turn.finished = true;
    turn.text = text;
    this.options.onUpdate({ id: turn.id, text, final: true });
  }

  private disableLocal(message: string): void {
    this.unavailable = true;
    if (this.current) this.finish(this.current);
    this.utterance = [];
    this.options.onIssue?.(message);
  }

  private enqueue(turn: VoiceTurn, frames: readonly Float32Array[], final: boolean): void {
    if (turn.finished) return;
    const samples = concatFloat32(frames);
    if (final) turn.finalizing = true;
    this.queue = this.queue.then(async () => {
      if (this.stopped || turn.finished || (!final && turn.finalizing)) return;
      if (this.unavailable) {
        this.finish(turn);
        return;
      }
      try {
        const text = (await this.recognize(samples, RATE)).trim();
        if (this.stopped || turn.finished) return;
        if (text) {
          this.options.onIssue?.(null);
          turn.text = text;
          if (!final) this.options.onUpdate({ id: turn.id, text, final: false });
        }
        if (final) this.finish(turn, this.options.requireFinalRecognition ? text : turn.text);
      } catch (error) {
        if (this.stopped || turn.finished) return;
        const reason = unavailableCaptionReason(error);
        if (reason) {
          this.finish(turn, this.options.requireFinalRecognition ? '' : turn.text);
          this.disableLocal(reason);
        } else if (final) {
          this.finish(turn, this.options.requireFinalRecognition ? '' : turn.text);
          this.options.onIssue?.('你的字幕识别失败，请重试');
        }
      }
    });
  }

  stop(): void {
    this.stopped = true;
    this.current = null;
    this.utterance = [];
    this.preRoll = [];
    this.pending = new Float32Array(0);
  }
}
