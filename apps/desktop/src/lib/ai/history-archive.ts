/** Non-blocking writer and recall reader for the persistent single-mode timeline. */
import {
  automationHistoryAppend,
  automationHistoryRecall,
  type AutomationHistoryEventInput,
  type AutomationHistoryFrame,
  type AutomationHistoryRecallQuery,
  type AutomationHistoryRecallResult,
} from '@/lib/rpc';
import { parseHistoryRecallQuery, type HistoryRecallQuery } from './history-query';

export interface HistoryRecorder {
  append(event: AutomationHistoryEventInput): void;
  recall(query: string | HistoryRecallQuery): Promise<{ frames: readonly AutomationHistoryFrame[]; text: string }>;
  flush(): Promise<void>;
  close(): Promise<void>;
}

interface HistoryArchiveDeps {
  readonly append?: (sessionId: string, events: readonly AutomationHistoryEventInput[]) => Promise<{ appended: number; lastId: number }>;
  readonly recall?: (sessionId: string, query: AutomationHistoryRecallQuery) => Promise<AutomationHistoryRecallResult>;
  readonly now?: () => number;
}

const MAX_QUEUED = 256;

export class HistoryArchive implements HistoryRecorder {
  private readonly appendRpc: NonNullable<HistoryArchiveDeps['append']>;
  private readonly recallRpc: NonNullable<HistoryArchiveDeps['recall']>;
  private readonly now: () => number;
  private chain: Promise<void> = Promise.resolve();
  private queued = 0;
  private droppedCount = 0;
  private failed = false;
  private closed = false;

  constructor(private readonly sessionId: string, deps: HistoryArchiveDeps = {}) {
    this.appendRpc = deps.append ?? automationHistoryAppend;
    this.recallRpc = deps.recall ?? automationHistoryRecall;
    this.now = deps.now ?? Date.now;
  }

  get degraded(): boolean { return this.failed; }
  get dropped(): number { return this.droppedCount; }

  /** Queue one event. Failures degrade history only; the live control loop never waits or fails on it. */
  append(event: AutomationHistoryEventInput): void {
    if (this.closed) return;
    if (this.failed || this.queued >= MAX_QUEUED) {
      this.droppedCount++;
      return;
    }
    this.queued++;
    this.chain = this.chain.then(async () => {
      if (this.failed) {
        this.queued--;
        this.droppedCount++;
        return;
      }
      try {
        await this.appendRpc(this.sessionId, [event]);
      } catch {
        this.failed = true;
      } finally {
        this.queued--;
      }
    });
  }

  async flush(): Promise<void> {
    await this.chain;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.flush();
  }

  async recall(query: string | HistoryRecallQuery): Promise<{ frames: readonly AutomationHistoryFrame[]; text: string }> {
    const parsed = parseHistoryRecallQuery(query, this.now());
    const result = await this.recallRpc(this.sessionId, parsed);
    return { frames: result.frames, text: result.text };
  }
}
