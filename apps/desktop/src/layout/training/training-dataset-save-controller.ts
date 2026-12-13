import { annotationPayload, type AnnotationPayload } from '@/lib/annotation-snapshot';
import { messageOf } from '@/lib/errors';
import type { RecordingTake } from '@/lib/recording-take';
import type { ExampleMark } from '@/features/device/yolo/dialog/types';

export const DATASET_SAVE_TIMEOUT_MS = 60_000;
const TIMEOUT_MESSAGE = '保存超时，结果尚未确认。请先备份本地标注项目，等待当前保存结束后重试；若一直未结束，请重启引擎后重新打开数据集核对，再恢复备份。';
interface Revision {
  readonly payload: AnnotationPayload;
  readonly recordings: readonly RecordingTake[] | undefined;
  readonly metadata: string;
}
interface Flight { readonly revision: Revision; timer: ReturnType<typeof setTimeout> | undefined; timedOut: boolean }
interface Waiter { resolve: () => void; reject: (error: unknown) => void }
interface Options {
  readonly deviceId?: string;
  readonly write: (payload: AnnotationPayload, recordings: readonly RecordingTake[] | undefined) => Promise<{ recordingsSaved?: boolean }>;
  readonly timeoutMs?: number;
  readonly initial?: { readonly marks: readonly ExampleMark[]; readonly recordings?: readonly RecordingTake[] };
}

function revisionOf(marks: readonly ExampleMark[], recordings: readonly RecordingTake[] | undefined): Revision {
  const payload = annotationPayload(marks);
  const captured = recordings?.map(({ id, recordingId, label, indices, createdAt, fps }) => ({
    id, recordingId, label, indices: [...indices], createdAt, ...(fps === undefined ? {} : { fps }),
  }));
  return {
    payload,
    recordings: captured,
    // Never stringify large base64 images: compare their immutable strings directly below.
    metadata: JSON.stringify([
      payload.annotationSnapshot.annotations,
      payload.imageSources,
      payload.samples.map(({ image: _image, ...rest }) => rest),
      captured ?? null,
    ]),
  };
}
function equal(a: Revision | undefined, b: Revision): boolean {
  return a !== undefined && (a === b || (a.metadata === b.metadata
    && a.payload.annotationSnapshot.images.length === b.payload.annotationSnapshot.images.length
    && a.payload.annotationSnapshot.images.every((image, index) => image === b.payload.annotationSnapshot.images[index])
    && a.payload.samples.length === b.payload.samples.length
    && a.payload.samples.every((sample, index) => sample.image === b.payload.samples[index]?.image)));
}

/** One transport lock, one replaceable pending snapshot; timeout never releases the lock. */
export class TrainingDatasetSaveController {
  private latest: Revision | undefined;
  private saved: Revision | undefined;
  private flight: Flight | undefined;
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private recordings: readonly RecordingTake[] | undefined;
  private ready = false;
  private disposed = false;
  private status = '';
  private listener: ((state: string) => void) | undefined;
  private waiting: (Waiter & { readonly promise: Promise<void> }) | undefined;

  constructor(private readonly options: Options) {
    if (options.initial) {
      this.capture(options.initial.marks, options.initial.recordings);
      this.saved = this.latest;
    }
  }

  subscribe(listener: (state: string) => void): () => void {
    this.disposed = false;
    this.listener = listener;
    listener(this.status);
    // React StrictMode can replay subscriptions without replacing the instance.
    if (this.flight && !this.flight.timedOut && this.flight.timer === undefined) this.armWatchdog(this.flight);
    return () => this.dispose();
  }

  private publish(state: string): void {
    this.status = state;
    if (!this.disposed) this.listener?.(state);
  }

  private capture(marks: readonly ExampleMark[], recordings: readonly RecordingTake[] | undefined): boolean {
    this.recordings = recordings;
    const next = revisionOf(marks, this.options.deviceId ? recordings : undefined);
    if (equal(this.latest, next)) return false;
    this.latest = next;
    return true;
  }

  changed = (marks: readonly ExampleMark[], recordings?: readonly RecordingTake[]): void => {
    if (this.disposed || !this.capture(marks, recordings)) return;
    this.clearDebounce();
    if (!this.flight && equal(this.saved, this.latest!)) {
      this.ready = false;
      this.publish('已保存');
      this.settle();
      return;
    }
    // An uncertain in-flight commit remains visible, even if the editor changes.
    if (!this.flight?.timedOut) this.publish('待保存');
    this.ready = false;
    this.debounce = setTimeout(() => {
      this.debounce = undefined;
      this.ready = true;
      this.pump();
    }, 600);
  };

  save = (marks: readonly ExampleMark[], recordings = this.recordings): Promise<void> => {
    if (!this.disposed) this.capture(marks, recordings);
    return this.flush();
  };

  flush = (): Promise<void> => {
    if (this.disposed) return Promise.reject(new Error('保存控制器已关闭'));
    if (this.flight?.timedOut) return Promise.reject(new Error(TIMEOUT_MESSAGE));
    this.clearDebounce();
    if (!this.latest || (!this.flight && equal(this.saved, this.latest))) {
      // An earlier waiter may still be pending (its flight failed after the editor moved on,
      // then the editor returned to the saved revision): nothing is left to wait for.
      this.settle();
      return Promise.resolve();
    }
    if (!this.waiting) {
      let resolve!: () => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
      this.waiting = { promise, resolve, reject };
    }
    const result = this.waiting.promise;
    this.ready = true;
    this.pump();
    return result;
  };

  private clearDebounce(): void {
    if (this.debounce !== undefined) clearTimeout(this.debounce);
    this.debounce = undefined;
  }

  private settle(error?: unknown): void {
    const waiting = this.waiting;
    this.waiting = undefined;
    if (error === undefined) waiting?.resolve();
    else waiting?.reject(error);
  }

  private pump(): void {
    if (this.disposed || this.flight || !this.latest || !this.ready) return;
    if (equal(this.saved, this.latest)) {
      this.publish('已保存');
      this.settle();
      return;
    }
    const flight: Flight = { revision: this.latest, timer: undefined, timedOut: false };
    this.flight = flight;
    this.ready = false;
    this.publish('保存中…');
    this.armWatchdog(flight);
    // Assimilate synchronous transport errors as well as rejected promises.
    void Promise.resolve().then(() => this.options.write(flight.revision.payload, flight.revision.recordings)).then((result) => {
      if (this.options.deviceId && flight.revision.recordings !== undefined && result.recordingsSaved !== true) {
        throw new Error('引擎未确认录像已保存，请先备份本地标注项目，再重启引擎后重试');
      }
      this.finish(flight);
    }, (error: unknown) => this.finish(flight, error)).catch((error: unknown) => this.finish(flight, error));
  }

  private armWatchdog(flight: Flight): void {
    flight.timer = setTimeout(() => {
      flight.timer = undefined;
      flight.timedOut = true;
      this.publish(TIMEOUT_MESSAGE);
      this.settle(new Error(TIMEOUT_MESSAGE));
    }, this.options.timeoutMs ?? DATASET_SAVE_TIMEOUT_MS);
  }

  private finish(flight: Flight, error?: unknown): void {
    if (this.flight !== flight) return;
    if (flight.timer !== undefined) clearTimeout(flight.timer);
    // A transport timeout is not cancellation: the engine may still commit later.
    // Unlike our watchdog, there is no remaining promise to reconcile, so keep
    // the lock until this controller is replaced after reopening the dataset.
    if (error !== undefined && /timeout|timed?\s*out|超时/i.test(messageOf(error))) {
      flight.timedOut = true;
      this.publish(TIMEOUT_MESSAGE);
      this.settle(new Error(TIMEOUT_MESSAGE));
      return;
    }
    this.flight = undefined;
    const current = equal(this.latest, flight.revision);
    if (error === undefined) this.saved = flight.revision;
    if (this.disposed) return;
    if (current) {
      this.ready = false;
      this.clearDebounce();
      if (error === undefined) {
        this.publish('已保存');
        this.settle();
      } else {
        this.publish(`保存失败：${messageOf(error)}`);
        this.settle(error);
      }
    } else {
      // A stale result must not clear the pending revision or replace its status.
      if (flight.timedOut) this.publish('待保存');
      this.pump();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.listener = undefined;
    this.clearDebounce();
    if (this.flight?.timer !== undefined) {
      clearTimeout(this.flight.timer);
      this.flight.timer = undefined;
    }
    this.settle(new Error('保存控制器已关闭'));
  }
}
