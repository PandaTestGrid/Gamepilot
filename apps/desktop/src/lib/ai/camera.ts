/**
 * 镜头拖动：GameScaling 的鼠标 X/Y → 触屏拖动（转镜头）。
 *
 * 用独立的 realtime input owner + **固定 pointer 9**：键盘计划占 0（摇杆）和 1..N（动作键），
 * pointer 9 留给镜头，所以「按住 W 走路」和「转镜头」可以并行，不会抢触点。
 * 只在动作里同时用了 ≥9 个动作键时才会和键盘计划撞 pointer 9（调用方会先判断）。
 */
import { isMovementKey } from '@/lib/input/keyboard-mapping-keys';
import { cameraSpeedScale } from '@/lib/input/camera-sensitivity';
import { createRealtimeInput } from '@/lib/input/realtime-input';

const CAMERA_POINTER = 9;
const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
/** 一次拖动分几步移动：像人手一样平滑划过去，而不是一帧跳到位 */
const SWIPE_STEPS = 10;
/** 每步之间停顿多久（越大越慢、每步越可见） */
const SWIPE_STEP_MS = 45;

/** 一次「从镜头原点拖一下」的驱动；可复用同一个 input（方向键按住连续转向时不必每 tick 新建）。 */
export interface CameraSwiper {
  readonly swipe: (
    camera: { readonly centerX: number; readonly centerY: number; readonly sensitivity?: number },
    mouse: readonly [number, number, number],
    signal?: AbortSignal,
  ) => Promise<void>;
  readonly dispose: () => Promise<boolean>;
}

export function createCameraSwiper(deviceId: string): CameraSwiper {
  const input = createRealtimeInput(deviceId);
  let disposed = false;
  let closing: Promise<boolean> | undefined;
  const dispose = (): Promise<boolean> => {
    disposed = true;
    closing ??= input.dispose();
    return closing;
  };
  return {
    swipe: async (camera, mouse, signal) => {
      let abortError: DOMException | undefined;
      let rejectAbort!: (error: DOMException) => void;
      const aborted = new Promise<never>((_, reject) => {
        rejectAbort = reject;
      });
      const onAbort = (): void => {
        abortError = new DOMException('Camera swipe aborted', 'AbortError');
        // Close the owner now, not after an in-flight send settles: this also
        // invalidates queued input before it can become a late down/move.
        void dispose().catch(() => undefined);
        rejectAbort(abortError);
      };
      const checkActive = (): void => {
        if (abortError) throw abortError;
        if (disposed) throw new Error('Camera input is disposed');
      };
      const send: typeof input.send = async (event) => {
        checkActive();
        const sent = await Promise.race([input.send(event), aborted]);
        checkActive();
        if (!sent) throw new Error('Camera input send failed');
        return sent;
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      // Observe the cancellation promise even for pre-aborted/zero-motion calls.
      void aborted.catch(() => undefined);
      try {
        if (signal?.aborted) onAbort();
        checkActive();
        const [mx, my] = mouse;
        if (mx === 0 && my === 0) return;
        const targetX = clamp01(camera.centerX + mx / 1000);
        const targetY = clamp01(camera.centerY + my / 1000);
        await send({
          type: 'touch',
          phase: 'down',
          pointerId: CAMERA_POINTER,
          x: camera.centerX,
          y: camera.centerY,
        });
        for (let step = 1; step <= SWIPE_STEPS; step += 1) {
          const t = step / SWIPE_STEPS;
          await send({
            type: 'touch',
            phase: 'move',
            pointerId: CAMERA_POINTER,
            x: camera.centerX + (targetX - camera.centerX) * t,
            y: camera.centerY + (targetY - camera.centerY) * t,
          });
          if (step < SWIPE_STEPS) {
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              await Promise.race([
                new Promise<void>((resolve) => {
                  timer = setTimeout(resolve, SWIPE_STEP_MS / cameraSpeedScale(camera.sensitivity));
                }),
                aborted,
              ]);
            } finally {
              clearTimeout(timer);
            }
          }
        }
        await send({ type: 'touch', phase: 'up', pointerId: CAMERA_POINTER, x: targetX, y: targetY });
      } catch (error) {
        if (!(await dispose())) throw new Error('Camera input disposal failed', { cause: error });
        throw error;
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    },
    dispose,
  };
}

/** 从镜头原点按鼠标位移拖一次；鼠标 0/0 时什么都不做。 */
export async function cameraLook(
  deviceId: string,
  camera: { readonly centerX: number; readonly centerY: number; readonly sensitivity?: number },
  mouse: readonly [number, number, number],
  signal?: AbortSignal,
): Promise<void> {
  const swiper = createCameraSwiper(deviceId);
  const dispose = async (): Promise<void> => {
    if (!(await swiper.dispose())) throw new Error('Camera input disposal failed');
  };
  try {
    await swiper.swipe(camera, mouse, signal);
  } finally {
    await dispose();
  }
}

/** 动作键是否占用到 pointer 9（占用时镜头要和键盘分开，避免撞触点）。 */
export function cameraPointerFree(actionKeys: readonly string[]): boolean {
  const buttons = new Set(actionKeys.filter((key) => !isMovementKey(key)));
  return buttons.size < 9;
}
