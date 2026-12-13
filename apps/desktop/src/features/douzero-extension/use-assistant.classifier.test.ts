import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { planCardTaps } from './autoplay-plan';
import { defaultRecognizer } from './recognizer-settings';
import type { Detection, ExtensionSdk, Frame, RecognizerSettings, RegionId, Settings } from './sdk';
import { useAssistant } from './use-assistant';

type Params = Record<string, unknown> | undefined;
const regions: Settings['regions'] = {
  hand: { x: 0.05, y: 0.7, width: 0.9, height: 0.28 },
  self: { x: 0.3, y: 0.4, width: 0.4, height: 0.2 },
  bottom: { x: 0.4, y: 0, width: 0.2, height: 0.1 },
};
const classifier: RecognizerSettings = {
  ...defaultRecognizer(),
  locatorModel: 'loc.pt',
  classifierModel: 'cls-1',
  minConfidence: 0.6,
  minMargin: 0.1,
  imgsz: 960,
};
const saved = (extra: Partial<Settings> = {}): Settings => ({
  regions,
  recognizer: classifier,
  ...extra,
});
const capture = { frameId: 'F1', width: 1920, height: 864, imageBase64: 'pixels' };
const found = (label: string, regionId: RegionId, x: number, confidence = 0.95): Detection => ({
  label,
  regionId,
  confidence,
  box: { x, y: 600, width: 77, height: 254 },
  source: 'locator+classifier',
  locatorConfidence: 0.9,
  margin: 0.8,
  classIndex: 3,
});
const classified = (detections: Detection[], extra: Partial<Frame> = {}): Frame => ({
  ...capture,
  detections,
  ambiguous: 0,
  rejected: 0,
  located: detections.length,
  timings: { locateMs: 30, classifyMs: 2, totalMs: 40 },
  ...extra,
});

let handlers: Record<string, (params: Params) => unknown>;
let stored: Settings;
const invoke = vi.fn<ExtensionSdk['invoke']>();
const sdk: ExtensionSdk = {
  context: { device: { id: 'host', name: 'Phone' } },
  invoke,
  onContextChanged: () => () => undefined,
};
function calls(method: string): Params[] {
  return invoke.mock.calls.filter(([name]) => name === method).map(([, params]) => params);
}
async function load(settings: Settings, withFrame = true) {
  stored = settings;
  const hook = renderHook(() => useAssistant(sdk));
  await waitFor(() => expect(hook.result.current.settings.recognizer).toEqual(settings.recognizer));
  if (withFrame)
    await act(async () => {
      await hook.result.current.sample(true);
    });
  return hook;
}
beforeEach(() => {
  vi.clearAllMocks();
  handlers = {};
  invoke.mockImplementation((method, params) => {
    try {
      if (handlers[method]) return Promise.resolve(handlers[method](params));
      if (method === 'storage.get') return Promise.resolve({ value: { assistant: stored } });
      if (method === 'vision.capture') return Promise.resolve(capture);
      return Promise.resolve({});
    } catch (cause) {
      return Promise.reject(cause instanceof Error ? cause : new Error(String(cause)));
    }
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('classifier recognition request', () => {
  it('calls only vision.detectClassify with calibrated regions, models and thresholds, pinned to the shown frame', async () => {
    handlers['vision.detectClassify'] = () => classified([found('3', 'hand', 100)]);
    const { result } = await load(saved());
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    expect(calls('vision.detectClassify')).toEqual([
      {
        deviceId: 'host',
        locatorModel: 'loc.pt',
        classifierModel: 'cls-1',
        regions: [
          { id: 'hand', ...regions.hand },
          { id: 'self', ...regions.self },
          { id: 'bottom', ...regions.bottom },
        ],
        locatorConfidence: 0.25,
        imgsz: 960,
        minConfidence: 0.6,
        minMargin: 0.1,
        frameId: 'F1',
      },
    ]);
    const request = calls('vision.detectClassify')[0]!;
    expect(request).not.toHaveProperty('confidence');
    expect(result.current.error).toBe('');
    expect(result.current.status).toBe('识别完成');
  });

  it('does not pin a frame for live sampling and passes tuned thresholds', async () => {
    handlers['vision.detectClassify'] = () => classified([]);
    const { result } = await load(
      saved({ recognizer: { ...classifier, imgsz: 640, minConfidence: 0.8, minMargin: 0 } }),
    );
    await act(async () => {
      await result.current.sample();
    });
    const request = calls('vision.detectClassify')[0]!;
    expect(request).not.toHaveProperty('frameId');
    expect(request).toMatchObject({ imgsz: 640, minConfidence: 0.8, minMargin: 0 });
  });

  it('skips regions whose bottom cards are already confirmed', async () => {
    handlers['vision.detectClassify'] = () => classified([]);
    const { result } = await load(saved({ recognizer: classifier }));
    act(() =>
      result.current.deal(
        { landlord: 'self', initialHand: [3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12], bottom: [3, 4, 5] },
        false,
      ),
    );
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    const ids = (calls('vision.detectClassify')[0]!.regions as { id: string }[]).map((item) => item.id);
    expect(ids).toEqual(['hand', 'self']);
  });

  it('asks for the missing model and never calls the engine', async () => {
    const { result } = await load(saved({ recognizer: { ...classifier, locatorModel: undefined } }));
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    expect(result.current.error).toBe('请先选择定位器模型');
    const second = await load(saved({ recognizer: { ...classifier, classifierModel: undefined } }));
    await act(async () => {
      await second.result.current.recognizeCurrent();
    });
    expect(second.result.current.error).toBe('请先选择分类器模型');
    expect(calls('vision.detectClassify')).toHaveLength(0);
  });

  it('asks for a region before recognising', async () => {
    const { result } = await load(saved({ regions: {} }));
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    expect(result.current.error).toBe('请先添加识别区域');
    expect(calls('vision.detectClassify')).toHaveLength(0);
  });

  it('refreshing the screenshot still uses vision.capture only', async () => {
    const { result } = await load(saved(), false);
    await act(async () => {
      await result.current.sample(true);
    });
    expect(calls('vision.capture')).toEqual([{ deviceId: 'host' }]);
    expect(calls('vision.detectClassify')).toHaveLength(0);
  });
});

describe('classifier response mapping', () => {
  it('maps labels to ranks per region and keeps pixel boxes on frame.detections', async () => {
    const hand = ['3', '3', '10', 'J', '小王'].map((label, index) => found(label, 'hand', 100 + index * 60));
    handlers['vision.detectClassify'] = () =>
      classified([...hand, found('2', 'self', 900), found('大王', 'bottom', 880)]);
    const { result } = await load(saved());
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    expect(result.current.error).toBe('');
    expect(result.current.latest).toEqual({ hand: [3, 3, 10, 11, 20], self: [17], bottom: [30] });
    expect(result.current.frame?.detections).toHaveLength(7);
    expect(result.current.frame?.detections?.[0]).toMatchObject({
      label: '3',
      regionId: 'hand',
      box: { x: 100, y: 600, width: 77, height: 254 },
      source: 'locator+classifier',
    });
    expect(result.current.frame?.timings?.totalMs).toBe(40);
    expect(result.current.frame?.located).toBe(7);
  });

  it('keeps the autoplay contract: hand strips from the classifier produce left-to-right taps', async () => {
    const hand = ['5', '3', '4'].map((label, index) => found(label, 'hand', 100 + index * 60));
    handlers['vision.detectClassify'] = () => classified(hand);
    const { result } = await load(saved());
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    const frame = result.current.frame!;
    const plan = planCardTaps(frame.detections, [5, 3], 'hand', frame);
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      const centre = (x: number): number => (x + 77 / 2) / 1920;
      expect(plan.taps).toHaveLength(2);
      expect(plan.taps[0]!.x).toBeCloseTo(centre(100), 9);
      expect(plan.taps[1]!.x).toBeCloseTo(centre(160), 9);
      expect(plan.taps.every((tap) => Math.abs(tap.y - (600 + 127) / 864) < 1e-9)).toBe(true);
    }
  });

  it('reports unknown labels as 未映射 and still shows the mapped ones', async () => {
    handlers['vision.detectClassify'] = () =>
      classified([found('3', 'hand', 100), found('背景', 'hand', 200), found('?', 'self', 300)]);
    const { result } = await load(saved());
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    expect(result.current.error).toBe('未映射标签：背景、?');
    expect(result.current.latest.hand).toEqual([3]);
  });

  it('treats ambiguous > 0 as unclear cards with a classifier-specific message', async () => {
    handlers['vision.detectClassify'] = () => classified([found('3', 'hand', 100)], { ambiguous: 2 });
    const { result } = await load(saved());
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    expect(result.current.error).toBe('有牌点识别不明确，请调整置信度或间隔阈值');
    expect(result.current.latest.hand).toEqual([3]);
  });

  it('rejects an invalid ambiguous count', async () => {
    handlers['vision.detectClassify'] = () => classified([], { ambiguous: -1 });
    const { result } = await load(saved());
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    expect(result.current.error).not.toBe('');
  });

  it('uses recognizer.minConfidence as the response threshold', async () => {
    handlers['vision.detectClassify'] = () =>
      classified([found('3', 'hand', 100, 0.7), found('4', 'hand', 200, 0.6)]);
    const { result } = await load(saved({ recognizer: { ...classifier, minConfidence: 0.6 } }));
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    expect(result.current.error).toBe('');
    expect(result.current.latest.hand).toEqual([3, 4]);
    handlers['vision.detectClassify'] = () => classified([found('3', 'hand', 100, 0.59)]);
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    expect(result.current.error).toBe('检测框、置信度或区域无效');
  });

  it('rejects boxes outside the frame and regions that were not requested', async () => {
    handlers['vision.detectClassify'] = () => classified([found('3', 'hand', 1900)]);
    const { result } = await load(saved());
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    expect(result.current.error).toBe('检测框、置信度或区域无效');
    handlers['vision.detectClassify'] = () => classified([found('3', 'up', 100)]);
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    expect(result.current.error).toBe('检测框、置信度或区域无效');
  });

  it('fails closed when the answer is for another screenshot', async () => {
    handlers['vision.detectClassify'] = () => classified([], { frameId: 'F2' });
    const { result } = await load(saved());
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    expect(result.current.error).toBe('截图已失效，请刷新截图');
  });
});

describe('classifier errors', () => {
  it.each([
    ['定位器模型不存在：loc.pt。请先在模型训练里训练定位器', '定位器模型不存在：loc.pt。请先在模型训练里训练定位器'],
    ['分类器不存在或登记信息损坏：cls-1。请先在模型训练里训练分类器', '分类器不存在或登记信息损坏：cls-1。请先在模型训练里训练分类器'],
    ['Extension lacks vision.read permission', '扩展缺少 vision.read 权限，请更新扩展'],
    ['Extension permission denied', '扩展缺少 vision.read 权限，请更新扩展'],
    ['Unsupported extension vision method', '当前版本不支持定位 + 分类器识别，请更新 GamePilot'],
    ['Extension method is not allowed', '当前版本不支持定位 + 分类器识别，请更新 GamePilot'],
    ['Extension call timed out', '识别超时，首次加载模型较慢，请再识别一次'],
    ['视觉服务正忙，请稍后重试', '视觉服务正忙，请稍后重试'],
  ])('surfaces "%s" as an actionable toast message', async (raw, shown) => {
    handlers['vision.detectClassify'] = () => {
      throw new Error(raw);
    };
    const { result } = await load(saved());
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    expect(result.current.error).toBe(shown);
  });

  it('stops continuous recognition on a classifier error', async () => {
    handlers['vision.detectClassify'] = () => {
      throw new Error('Extension lacks vision.read permission');
    };
    const { result } = await load(saved());
    act(() => result.current.toggle());
    await waitFor(() => expect(result.current.error).toBe('扩展缺少 vision.read 权限，请更新扩展'));
    await waitFor(() => expect(result.current.running).toBe(false));
  });
});

describe('setRecognizer', () => {
  it('persists a change and clears stale detections', async () => {
    handlers['vision.detectClassify'] = () => classified([found('3', 'hand', 100)]);
    const { result } = await load(saved());
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    expect(result.current.latest.hand).toEqual([3]);
    vi.useFakeTimers();
    act(() => result.current.setRecognizer({ minConfidence: 0.75, classifierModel: 'cls-2' }));
    expect(result.current.settings.recognizer).toMatchObject({ minConfidence: 0.75, classifierModel: 'cls-2' });
    expect(result.current.latest).toEqual({});
    expect(result.current.frame?.detections).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    const writes = calls('storage.set');
    expect(writes).toHaveLength(1);
    expect(
      (writes[0] as { value: { assistant: Settings } }).value.assistant.recognizer,
    ).toMatchObject({ minConfidence: 0.75, classifierModel: 'cls-2', locatorModel: 'loc.pt' });
  });

  it('re-recognises the shown frame with the new thresholds when idle', async () => {
    handlers['vision.detectClassify'] = () => classified([found('3', 'hand', 100)]);
    const { result } = await load(saved());
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    vi.useFakeTimers();
    act(() => result.current.setRecognizer({ minConfidence: 0.7 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    const requests = calls('vision.detectClassify');
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({ minConfidence: 0.7, frameId: 'F1' });
  });

  it('does not re-recognise (or toast) while a model is still missing', async () => {
    const { result } = await load(saved({ recognizer: defaultRecognizer() }));
    vi.useFakeTimers();
    act(() => result.current.setRecognizer({ minConfidence: 0.7 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(result.current.settings.recognizer?.minConfidence).toBe(0.7);
    expect(result.current.error).toBe('');
    expect(calls('vision.detectClassify')).toHaveLength(0);
  });

  it('ignores no-op and invalid patches', async () => {
    const { result } = await load(saved());
    vi.useFakeTimers();
    act(() => {
      result.current.setRecognizer({ minConfidence: 0.6 });
      result.current.setRecognizer({ imgsz: 111 as 960 });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(calls('storage.set')).toHaveLength(0);
    expect(result.current.settings.recognizer?.imgsz).toBe(960);
  });

  it('keeps the recognizer when calibration changes', async () => {
    const { result } = await load(saved());
    act(() =>
      result.current.configure({
        ...result.current.settings,
        regions: { ...regions, up: { x: 0.1, y: 0.4, width: 0.2, height: 0.2 } },
      }),
    );
    expect(result.current.settings.recognizer).toEqual(classifier);
  });
});
