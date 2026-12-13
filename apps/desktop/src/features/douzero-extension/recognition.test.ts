import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAssistant } from './use-assistant';
import { defaultRecognizer } from './recognizer-settings';
import type { Detection, ExtensionSdk, RegionId, Settings } from './sdk';

const invoke = vi.fn<ExtensionSdk['invoke']>();
const regions: Settings['regions'] = {
  hand: { x: 0, y: 0, width: 0.15, height: 1 },
  self: { x: 0.2, y: 0, width: 0.15, height: 1 },
  up: { x: 0.4, y: 0, width: 0.15, height: 1 },
  down: { x: 0.6, y: 0, width: 0.15, height: 1 },
  bottom: { x: 0.8, y: 0, width: 0.15, height: 1 },
};
const settings: Settings = {
  regions,
  recognizer: { ...defaultRecognizer(), locatorModel: 'loc.pt', classifierModel: 'cls-1', minConfidence: 0.5 },
};
const detection = (label: string, regionId: RegionId): Detection => ({
  label,
  regionId,
  confidence: 0.9,
  box: { x: 1, y: 1, width: 10, height: 10 },
});
const sdk: ExtensionSdk = {
  context: { device: { id: 'host', name: 'Phone' } },
  invoke,
  onContextChanged: () => () => undefined,
};
let detections: Detection[];
let ambiguous = 0;
beforeEach(() => {
  vi.clearAllMocks();
  ambiguous = 0;
  detections = [
    detection('3', 'hand'),
    detection('4', 'hand'),
    detection('A', 'up'),
    detection('2', 'bottom'),
  ];
  invoke.mockImplementation((method: string) =>
    Promise.resolve(
      method === 'storage.get'
        ? { value: { assistant: settings } }
        : method === 'vision.detectClassify'
          ? { frameId: 'hash-one', width: 100, height: 100, imageBase64: 'abc', detections, ambiguous }
          : {},
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('recognition independent of initialized game history', () => {
  it.each([1, -1, NaN])(
    'blocks advice and game updates on ambiguous or invalid ambiguity count %s',
    async (count) => {
      ambiguous = count;
      detections = detections.filter((item) => item.regionId !== 'bottom');
      const { result } = renderHook(() => useAssistant(sdk));
      await waitFor(() => expect(result.current.settings.recognizer?.locatorModel).toBe('loc.pt'));
      act(() =>
        result.current.deal(
          {
            landlord: 'self',
            initialHand: [3, 3, 3, 4, 4, 5, 6, 7, 8, 9, 10, 10, 11, 12, 13, 14, 17, 17, 20, 30],
            bottom: [3, 20, 30],
          },
          false,
        ),
      );
      await act(async () => {
        await result.current.sample();
      });
      expect(result.current.latest.hand).toEqual([3, 4]);
      expect(result.current.game?.history).toEqual([]);
      expect(result.current.error).not.toBe('');
      await act(async () => {
        await result.current.analyze();
      });
      expect(invoke.mock.calls.some(([method]) => method === 'model.infer')).toBe(false);
    },
  );

  it('shows recognized cards in each configured region before game confirmation', async () => {
    const { result } = renderHook(() => useAssistant(sdk));
    await waitFor(() => expect(result.current.settings.recognizer?.locatorModel).toBe('loc.pt'));
    act(() => result.current.configure(settings));
    expect(result.current.game).toBeNull();
    await act(async () => {
      await result.current.sample();
    });
    expect(result.current.latest).toEqual({ hand: [3, 4], self: [], up: [14], down: [], bottom: [17] });
    expect(result.current.game).toBeNull();
    expect(result.current.error).toBe('');
    expect(invoke).toHaveBeenCalledWith('vision.detectClassify', {
      deviceId: 'host',
      locatorModel: 'loc.pt',
      classifierModel: 'cls-1',
      regions: Object.entries(regions).map(([id, region]) => ({ id, ...region })),
      locatorConfidence: 0.25,
      imgsz: 960,
      minConfidence: 0.5,
      minMargin: 0.1,
    });
    expect(invoke.mock.calls.some(([method]) => method === 'model.infer')).toBe(false);
  });

  it('retains known-card previews when another raw model label is unmapped', async () => {
    detections.push(detection('unmapped', 'down'));
    const { result } = renderHook(() => useAssistant(sdk));
    await waitFor(() => expect(result.current.settings.recognizer?.locatorModel).toBe('loc.pt'));
    act(() => result.current.configure(settings));
    await act(async () => {
      await result.current.sample();
    });
    expect(result.current.latest.hand).toEqual([3, 4]);
    expect(result.current.latest.up).toEqual([14]);
    expect(result.current.latest.bottom).toEqual([17]);
    expect(result.current.latest.down).toEqual([]);
    expect(result.current.error).toContain('未映射标签：unmapped');
    expect(result.current.game).toBeNull();
    expect(result.current.frame?.detections).toHaveLength(5);
    expect(invoke.mock.calls.some(([method]) => method === 'model.infer')).toBe(false);
  });
});
