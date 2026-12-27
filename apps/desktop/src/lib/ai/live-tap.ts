/** Duplex click feedback. Pixel movement is evidence, never proof the requested action succeeded. */
import { fetchFrameDataUrl } from '@/lib/rpc';
import { useSessionStore } from '@/stores/session.store';
import { sleep } from './agent-tool-utils';
import { validatePointerArgs } from './pointer-coordinates';

interface Tap {
  deviceId: string;
  x: number;
  y: number;
  button: 'left' | 'right';
}

export function parseTap(deviceId: string, json: string): Tap {
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(json) as Record<string, unknown>;
  } catch {
    throw new Error('点击参数无效，未发送操作');
  }
  validatePointerArgs('tap_screen', args ?? {});
  return { deviceId, x: Number(args.x), y: Number(args.y), button: args.button === 'right' ? 'right' : 'left' };
}

const WIDTH = 96;
const HEIGHT = 54;
type Sample = Uint8ClampedArray | null;

async function sample(deviceId: string): Promise<Sample> {
  try {
    const url = await fetchFrameDataUrl(deviceId);
    if (!url) return null;
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, WIDTH, HEIGHT);
    return ctx.getImageData(0, 0, WIDTH, HEIGHT).data;
  } catch {
    return null;
  }
}

export function frameChanged(before: Sample, after: Sample, point: Pick<Tap, 'x' | 'y'>): boolean | null {
  if (!before || !after) return null;
  let total = 0;
  let nearby = 0;
  for (let i = 0; i < before.length; i += 4) {
    const delta = Math.abs(before[i]! - after[i]!) + Math.abs(before[i + 1]! - after[i + 1]!)
      + Math.abs(before[i + 2]! - after[i + 2]!);
    if (delta < 72) continue;
    const pixel = i / 4;
    if (Math.abs(pixel % WIDTH - point.x * WIDTH) <= 5 && Math.abs(Math.floor(pixel / WIDTH) - point.y * HEIGHT) <= 4) {
      nearby++;
    }
    // Ignore isolated JPEG noise and tiny animated elements away from the target.
    if (++total >= WIDTH * HEIGHT * 0.025 || nearby >= 6) return true;
  }
  return false;
}

export class LiveTapGuard {
  private last?: { tap: Tap; frame: Sample; misses: number };

  async prepare(tap: Tap) {
    const before = await sample(tap.deviceId);
    const last = this.last;
    const same = last && last.tap.deviceId === tap.deviceId && last.tap.button === tap.button
      && Math.hypot(last.tap.x - tap.x, last.tap.y - tap.y) < 0.025;
    const misses = same && !frameChanged(last.frame, before, tap) ? last.misses : 0;
    if (misses >= 2) throw new Error('同一位置连续两次未确认变化，已停止重复点击，请重新识别目标');
    return async (signal: AbortSignal) => {
      const index = useSessionStore.getState().frames[tap.deviceId]?.index;
      await sleep(400, signal);
      const next = useSessionStore.getState().frames[tap.deviceId]?.index;
      const stale = index !== undefined && (next === undefined || next <= index);
      const after = signal.aborted || stale ? null : await sample(tap.deviceId);
      const changed = frameChanged(before, after, tap);
      if (!signal.aborted) this.last = { tap, frame: after, misses: changed ? 0 : misses + 1 };
      const evidence = changed === null ? '画面无法验证' : changed ? '画面有变化' : '画面无明显变化';
      const label = tap.button === 'right' ? '右键点击' : '点击';
      const feedback = `已发送${label} · ${evidence}`;
      return {
        feedback,
        detail: `${label} (${tap.x}, ${tap.y}) · ${evidence}`,
        response: {
          status: changed ? 'observed_change' : changed === false ? 'unchanged' : 'unverified',
          sent: true, changed, x: tap.x, y: tap.y, button: tap.button,
          result: `${feedback}。请根据最新画面确认目标状态，不能仅凭像素变化断言成功。未确认时不要重复点击。`,
        },
      };
    };
  }
}
