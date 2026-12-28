/**
 * 游戏操作模型的运行环（帧 → 预测 → 解析 → 执行键鼠 → 记历史）。
 *
 * 模型 HTTP 走引擎 `action.predict`（避免 CORS）；键位执行复用 `runKeyboardControl`
 * （W/A/S/D→摇杆、动作键→触点），因此必须已连接 Android/模拟器并启用游戏档案。
 *
 * 连续相同动作保持触点；停止/暂停必须取消执行并确认释放，迟到的预测不得重新按下。
 * 鼠标位移 X/Y/Z 在 Android 侧转成可取消的触屏拖动（见 camera.ts）。
 */
import {
  buildKeyBindings,
  buildSystemPrompt,
  normalizeActionText,
  parseAction,
  stepsToEvents,
} from '@/lib/ai/gamescaling';
import { encodeFrame } from '@/lib/ai/action-frame';
import { cameraLook, cameraPointerFree } from '@/lib/ai/camera';
import { ensureEgressConsent } from '@/lib/ai/egress-consent';
import { runKeyboardControl } from '@/lib/ai/keyboard-control';
import { fetchFrame, predictAction, releaseAllInput } from '@/lib/rpc';
import { useActionModelStore } from '@/stores/actionModel.store';
import { useChatStore } from '@/stores/chat.store';
import { useDeviceStore } from '@/stores/device.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';

interface ActiveRun {
  readonly controller: AbortController;
  readonly deviceId: string;
}

let activeRun: ActiveRun | null = null;
/** 正在执行的动作计划：停止时立刻中断并松键（不等模型推理返回）。 */
let activeAction: AbortController | null = null;
let activeActionTask: Promise<void> | null = null;
let activeCamera: AbortController | null = null;
let activeCameraTask: Promise<void> | null = null;
let releaseBarrier: Promise<void> | null = null;
let inputEpoch = 0;
/** Monotonic intent token: stop/start deferrals may only run for the latest click. */
let startToken = 0;
let permissionWatch: (() => void) | null = null;

function reportInputFailure(error: unknown): void {
  useActionModelStore.getState().setError(`输入释放/执行失败：${messageOf(error)}`);
}

/** Cancel producers first, drain owner queues, then release the original device. */
function cancelInput(deviceId: string | null): void {
  inputEpoch += 1;
  activeAction?.abort();
  activeCamera?.abort();
  const tasks = [activeActionTask, activeCameraTask].filter((task) => task !== null);
  const previous = releaseBarrier;
  const cleanup = (async () => {
    // Send an immediate release as well as the final ordered fence after pending sends settle.
    const immediate = deviceId ? releaseAllInput(deviceId).catch(reportInputFailure) : Promise.resolve();
    await Promise.allSettled([...tasks, previous, immediate]);
    if (deviceId) await releaseAllInput(deviceId);
  })();
  releaseBarrier = cleanup;
  void cleanup.catch(reportInputFailure).finally(() => {
    if (releaseBarrier === cleanup) releaseBarrier = null;
  });
}

/**
 * 动作执行后保持最后一组键的时间（ms）。
 *
 * 模型的动作是「6 组 × 33ms」，但如果下一轮还是同一个动作，就必须继续按住——
 * 否则移动会「走一下松一下」地抖。所以这里保持到「下一轮动作变化 / 停止 / 暂停」为止。
 * 单计划的 atMs 上限为 10000；9s 后会安全释放，下一次预测再重新执行。
 */
const HOLD_MS = 9_000;

// Development reload must not orphan a held joystick owned by the previous module instance.
if (import.meta.hot) import.meta.hot.dispose(() => {
  permissionWatch?.();
  permissionWatch = null;
  stopActionModel();
});

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isActionModelRunning(): boolean {
  return activeRun !== null;
}

export function startActionModel(): void {
  if (activeRun) return;
  if (useChatStore.getState().permission === 'readonly') {
    useActionModelStore.getState().setError('当前是「只读」权限，无法启动操作模型');
    return;
  }
  permissionWatch ??= useChatStore.subscribe((current, previous) => {
    if (current.permission === 'readonly' && previous.permission !== 'readonly') {
      stopActionModel();
      useActionModelStore.getState().setError('权限已切换为只读，操作模型已停止');
    }
  });
  const token = ++startToken;
  if (releaseBarrier) {
    // A previous stop is still releasing. Honour the latest click instead of silently
    // ignoring it (the panel would otherwise look like the button does nothing).
    void releaseBarrier.finally(() => {
      if (token === startToken && !activeRun) startActionModel();
    });
    return;
  }
  const device = useDeviceStore.getState();
  const deviceId = device.activeId;
  const target = device.devices.find((item) => item.id === deviceId);
  if (!target || target.status !== 'connected' || (target.kind !== 'android' && target.kind !== 'emulator')) {
    useActionModelStore.getState().setError('需要先连接一台 Android 设备 / 模拟器');
    return;
  }
  const controller = new AbortController();
  activeRun = { controller, deviceId };
  useActionModelStore.getState().setRunning(true);
  useActionModelStore.getState().setPaused(false);
  useActionModelStore.getState().setError(null);
  void run(deviceId, controller.signal)
    .catch((error) => {
      // 旧 run 被停止后可能还会冒错；只有当前 run 才写错误。
      if (activeRun?.controller === controller) useActionModelStore.getState().setError(messageOf(error));
    })
    .finally(() => {
      if (activeRun?.controller === controller) {
        activeRun = null;
        controller.abort();
        cancelInput(deviceId);
        useActionModelStore.getState().setRunning(false);
      }
    });
}

/** 兜底：让引擎释放所有实时输入 owner 的触点/按键（防止卡住一直走/一直按）。 */
export function releaseActionInput(): void {
  cancelInput(activeRun?.deviceId ?? useDeviceStore.getState().activeId);
}

export function pauseActionModel(): void {
  useActionModelStore.getState().setPaused(true);
  // 立刻松掉当前动作；暂停期间不取帧、不推理、不按键。
  releaseActionInput();
}

export function resumeActionModel(): void {
  useActionModelStore.getState().setPaused(false);
}

export function stopActionModel(): void {
  // 立刻松掉正在执行的动作并让界面马上显示「已停止」，不等在途的推理返回。
  startToken += 1; // cancel any start deferred behind the release barrier
  const run = activeRun;
  activeRun = null;
  run?.controller.abort();
  cancelInput(run?.deviceId ?? useDeviceStore.getState().activeId);
  useActionModelStore.getState().setPaused(false);
  useActionModelStore.getState().setRunning(false);
}

/** 暂停期间在这里等待，恢复或停止时返回。 */
async function waitForResume(signal: AbortSignal): Promise<void> {
  while (useActionModelStore.getState().paused && !signal.aborted) {
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, 100);
    });
  }
}

async function run(deviceId: string, signal: AbortSignal): Promise<void> {
  try {
    await runLoop(deviceId, signal);
  } catch (error) {
    if (signal.aborted) return; // 主动停止不算错误
    throw error;
  }
}

async function runLoop(deviceId: string, signal: AbortSignal): Promise<void> {
  const history: { image: string; action: string }[] = [];
  // 当前「保持」中的计划：动作执行完后继续按住最后一组键，等下一轮动作到达再中断。
  let holdController: AbortController | null = null;
  let holdTask: Promise<void> | null = null;
  /** 上一轮执行过的动作；相同就继续按住，不松开重来。 */
  let lastActionKey: string | null = null;
  /** 当前是否真的还按着（保持计划在跑，没被中断 / 自然结束）。 */
  let holdActive = false;

  const releaseHold = async (): Promise<void> => {
    const controller = holdController;
    const task = holdTask;
    holdController = null;
    holdTask = null;
    holdActive = false;
    if (activeAction === controller) activeAction = null;
    if (!controller) return;
    controller.abort();
    await task;
  };

  try {
    while (!signal.aborted) {
      if (useActionModelStore.getState().paused) {
        // 暂停：先松掉当前动作，然后原地等，不取帧/不推理/不按键。
        await releaseHold();
        lastActionKey = null; // 恢复后即使动作相同也要重新按下去
        await waitForResume(signal);
        continue;
      }
      const deviceState = useDeviceStore.getState();
      const target = deviceState.devices.find((item) => item.id === deviceId);
      if (deviceState.activeId !== deviceId || !target || target.status !== 'connected') {
        throw new Error('设备已断开或切换，操作模型停止');
      }
      if (target.kind !== 'android' && target.kind !== 'emulator') {
        throw new Error('操作模型当前只支持 Android / 模拟器（键盘映射转触屏）');
      }
      const profileState = useGameProfileStore.getState();
      const profile = profileState.profiles.find((item) => item.id === profileState.activeId) ?? null;
      if (!profile) {
        throw new Error('需要先启用一个游戏档案（键盘映射）');
      }
      const epoch = inputEpoch;
      const stale = (): boolean =>
        signal.aborted || epoch !== inputEpoch || useActionModelStore.getState().paused;
      if (releaseBarrier) {
        await releaseBarrier;
        continue;
      }
      const config = useActionModelStore.getState().config;
      if (!(await ensureEgressConsent(config.baseUrl, 'screen', useChatStore.getState().permission, signal))) {
        throw new Error('未允许把画面发送到操作模型服务');
      }
      if (stale()) continue;

      const frame = await fetchFrame(deviceId);
      if (stale()) continue;
      if (!frame) throw new Error('取不到当前画面帧');

      const frameImage = await encodeFrame(frame, config.maxSide);
      if (stale()) continue;
      useActionModelStore.getState().setLastImage(frameImage.dataUrl);
      const image = frameImage.base64;
      const buttons = profile.buttons ?? [];
      const system = buildSystemPrompt(
        config.gameName || profile.name,
        config.gameRules,
        buildKeyBindings(buttons),
      );

      // 推理期间上一轮动作仍在保持（不松键）。
      const startedAt = performance.now();
      const { content } = await predictAction({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        model: config.model,
        mode: config.mode,
        system,
        history,
        image,
        temperature: config.temperature,
        maxTokens: config.maxTokens,
      });
      const latencyMs = performance.now() - startedAt;
      if (stale()) continue;
      useActionModelStore.getState().setLastTiming(latencyMs, frameImage.width, frameImage.height);

      const parsed = parseAction(content);
      const actionText = normalizeActionText(
        parsed.parsed ? parsed.mouse : null,
        parsed.parsed ? parsed.steps : [],
      );
      useActionModelStore.getState().setLastResult({
        raw: content,
        action: actionText,
        mouse: parsed.parsed ? parsed.mouse : null,
        steps: parsed.parsed ? parsed.steps : [],
      });

      // 动作没变且还按着：保持住，不松开、不重按（移动才连续）。
      // 动作变了、或保持已自然结束，才中断旧计划、按新动作重来。
      const events = parsed.parsed ? stepsToEvents(parsed.steps, buttons, HOLD_MS) : [];
      const actionKey = JSON.stringify(parsed.steps);
      if (actionKey !== lastActionKey || !holdActive) {
        await releaseHold();
        if (stale()) continue;
        if (events.length > 0) {
          const controller = new AbortController();
          // 停止运行 → 立刻中断当前动作（松键），不用等下一轮循环。
          const onAbort = (): void => controller.abort();
          signal.addEventListener('abort', onAbort, { once: true });
          holdController = controller;
          activeAction = controller;
          holdActive = true;
          holdTask = runKeyboardControl({ mode: 'mapped', events }, controller.signal, {
            allowBackground: true,
          })
            .then(() => undefined)
            .catch((error) => {
              const message = messageOf(error);
              const cleanupFailed = /cleanup failed|disposal failed/.test(message);
              const safetyCancelled = message.startsWith('keyboard_control cancelled:');
              if (safetyCancelled && !cleanupFailed) {
                // Internal focus/profile gates cancel independently of our outer signal.
                // Pause the producer too, otherwise the next prediction presses again.
                if (!controller.signal.aborted && !signal.aborted && activeRun?.controller.signal === signal)
                  pauseActionModel();
                return;
              }
              if (!controller.signal.aborted || cleanupFailed) reportInputFailure(error);
            })
            .finally(() => {
              signal.removeEventListener('abort', onAbort);
              if (activeAction === controller) {
                activeAction = null;
                activeActionTask = null;
              }
              holdActive = false;
            });
          activeActionTask = holdTask;
        }
        lastActionKey = actionKey;
      }
      // 镜头拖动与按键并行（触屏镜头 = 从原点拖一次；占 pointer 9，不抢 0..8）。
      const camera = profile.camera;
      const mouse = parsed.parsed ? parsed.mouse : null;
      const actionKeys = events.filter((event) => event.phase === 'down').map((event) => event.key);
      if (camera && mouse && (mouse[0] !== 0 || mouse[1] !== 0) && cameraPointerFree(actionKeys)) {
        activeCamera?.abort();
        const controller = new AbortController();
        const onAbort = (): void => controller.abort();
        signal.addEventListener('abort', onAbort, { once: true });
        activeCamera = controller;
        activeCameraTask = cameraLook(deviceId, camera, mouse, controller.signal)
          .catch((error) => {
            if (!controller.signal.aborted || /cleanup failed|disposal failed/.test(messageOf(error)))
              reportInputFailure(error);
          })
          .finally(() => {
            signal.removeEventListener('abort', onAbort);
            if (activeCamera === controller) {
              activeCamera = null;
              activeCameraTask = null;
            }
          });
      }

      history.push({ image, action: actionText });
      const limit = Math.max(0, Math.floor(config.historyLen));
      if (history.length > limit) history.splice(0, history.length - limit);
    }
  } finally {
    await releaseHold();
  }
}
