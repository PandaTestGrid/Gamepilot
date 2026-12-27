/** One AI turn owns at most one device, including gestures spanning several tool calls. */
import { createInputOwner } from '@/lib/input/input-owner';
import { cancelAgentControl } from '@/lib/rpc';
import { acquireDeviceInput, releaseDeviceInput } from './input-guard';

export class TurnInput {
  owner?: string;
  private deviceId?: string;
  private touchHeld = false;
  private readonly signal?: AbortSignal;

  constructor(signal?: AbortSignal) {
    this.signal = signal;
  }

  private readonly interrupt = (): void => {
    if (this.deviceId && this.owner) {
      void cancelAgentControl(this.deviceId, this.owner).catch(() => undefined);
    }
  };

  async acquire(deviceId: string, tool: string, moving: boolean): Promise<void> {
    if (this.signal?.aborted) throw new Error('操作已取消');
    if (this.deviceId && deviceId !== this.deviceId) {
      throw new Error('当前设备已切换，请先结束上一台设备的手势');
    }
    if (this.touchHeld) {
      if (tool !== 'touch_screen') throw new Error('触控尚未抬起，请先执行 touch_screen up');
      return;
    }
    if (moving) {
      if (tool !== 'move_update' && tool !== 'move_stop') throw new Error('请先用 move_stop 结束持续移动');
      return;
    }
    this.owner ??= createInputOwner('agent');
    await acquireDeviceInput(deviceId, this.owner);
    this.deviceId = deviceId;
    if (this.signal?.aborted) {
      await this.release();
      throw new Error('操作已取消');
    }
    this.signal?.addEventListener('abort', this.interrupt, { once: true });
  }

  setTouchHeld(held: boolean): void {
    this.touchHeld = held;
  }

  async finishTool(moving: boolean): Promise<void> {
    if (!moving && !this.touchHeld) await this.release();
  }

  async release(): Promise<void> {
    this.signal?.removeEventListener('abort', this.interrupt);
    if (this.deviceId && this.owner) {
      await releaseDeviceInput(this.deviceId, this.owner);
      this.deviceId = undefined;
    }
    this.touchHeld = false;
  }
}
