/** 语音活动检测：只有持续足够久的声音才算开始说话，短暂噪声不触发。 */

export interface VoiceActivityOptions {
  /** 高于该 dBFS 视为有声帧 */
  readonly thresholdDbfs: number;
  /** 需要连续有声达到该时长才认定开始说话 */
  readonly minSpeechMs: number;
  /** 说话后静音达到该时长触发一次 pause */
  readonly pauseMs?: number;
  /** 说话后静音达到该时长触发一次 silenceEnd */
  readonly silenceEndMs?: number;
}

export interface VoiceActivityFrame {
  readonly voiced: boolean;
  /** 首次达到连续说话时长 */
  readonly speechStarted: boolean;
  readonly pause: boolean;
  readonly silenceEnd: boolean;
}

export function frameDbfs(samples: Float32Array): number {
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index]!;
    sum += sample * sample;
  }
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  return 20 * Math.log10(Math.max(rms, 1e-9));
}

export class VoiceActivityDetector {
  private readonly options: VoiceActivityOptions;
  private started = false;
  private loudStreakMs = 0;
  private silentMs = 0;
  private pauseNotified = false;
  private silenceEndNotified = false;
  private snapshotMarked = false;
  private speechAfterSnapshotFlag = false;

  constructor(options: VoiceActivityOptions) {
    this.options = options;
  }

  get hasSpeech(): boolean {
    return this.started;
  }

  get speechAfterSnapshot(): boolean {
    return this.speechAfterSnapshotFlag;
  }

  /** 标记提前转写快照点：之后再有有声帧则说明快照已过期。 */
  markSnapshot(): void {
    this.snapshotMarked = true;
    this.speechAfterSnapshotFlag = false;
  }

  push(dbfs: number, frameMs: number): VoiceActivityFrame {
    const voiced = dbfs > this.options.thresholdDbfs;
    if (voiced) {
      this.loudStreakMs += frameMs;
      let speechStarted = false;
      if (!this.started && this.loudStreakMs >= this.options.minSpeechMs) {
        this.started = true;
        speechStarted = true;
      }
      this.silentMs = 0;
      if (this.snapshotMarked) {
        this.speechAfterSnapshotFlag = true;
      }
      return { voiced, speechStarted, pause: false, silenceEnd: false };
    }
    this.loudStreakMs = 0;
    if (!this.started) {
      return { voiced, speechStarted: false, pause: false, silenceEnd: false };
    }
    this.silentMs += frameMs;
    let pause = false;
    let silenceEnd = false;
    const pauseMs = this.options.pauseMs;
    if (pauseMs !== undefined && !this.pauseNotified && this.silentMs >= pauseMs) {
      this.pauseNotified = true;
      this.markSnapshot();
      pause = true;
    }
    const silenceEndMs = this.options.silenceEndMs;
    if (silenceEndMs !== undefined && !this.silenceEndNotified && this.silentMs >= silenceEndMs) {
      this.silenceEndNotified = true;
      silenceEnd = true;
    }
    return { voiced, speechStarted: false, pause, silenceEnd };
  }
}
