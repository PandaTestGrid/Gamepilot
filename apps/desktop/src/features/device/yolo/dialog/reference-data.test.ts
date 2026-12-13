import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadTrainingAnnotations, saveTrainingAnnotations, validTextPrompts } from './reference-data';
import type { ExampleMark } from './types';
const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/lib/rpc/transport', () => ({ rpc }));
const mark: ExampleMark = {
  id: 'image',
  rect: [0, 0, 0.5, 0.5],
  label: '按钮',
  enabled: true,
  color: '#fff',
  image: 'data:image/png;base64,a',
  width: 100,
  height: 100,
};
beforeEach(() => rpc.mockReset());
describe('reference / training persistence boundary', () => {
  it('exports only enabled explicit training annotations, never legacy or explicit references', async () => {
    rpc.mockResolvedValue({});
    await saveTrainingAnnotations('device', '目标', [
      mark,
      { ...mark, id: 'reference', sample: true },
      { ...mark, id: 'disabled', sample: false, enabled: false },
      { ...mark, id: 'training', sample: false },
    ]);
    expect(rpc).toHaveBeenCalledWith('recognizer.annotations.save', {
      deviceId: 'device',
      label: '目标',
      includeImages: false,
      images: [mark.image],
      annotations: [
        {
          rect: mark.rect,
          label: mark.label,
          imageId: 0,
          width: 100,
          height: 100,
        },
      ],
    });
  });
  it('many boxes send each full image once and request only a compact acknowledgement', async () => {
    rpc.mockResolvedValue({ count: 1000 });
    await saveTrainingAnnotations('device', '目标', Array.from({ length: 1000 }, (_, index) => ({ ...mark, id: String(index), sample: false })));
    const sent = rpc.mock.calls[0]![1] as { images: string[]; annotations: object[]; includeImages: boolean };
    expect(sent.images).toEqual([mark.image]);
    expect(sent.annotations).toHaveLength(1000);
    expect(sent.annotations[0]).not.toHaveProperty('image');
    expect(sent.includeImages).toBe(false);
  });
  it('can clear annotations without sending references', async () => {
    rpc.mockResolvedValue({});
    await saveTrainingAnnotations('device', '目标', [mark]);
    expect(rpc.mock.calls[0]?.[1]).toMatchObject({ annotations: [] });
  });
  it('sends and restores the recording frame source of video annotations', async () => {
    rpc.mockResolvedValue({});
    await saveTrainingAnnotations('device', '目标', [
      { ...mark, id: 'video', sample: false, recordingId: 'rec-1', frameIndex: 12 },
      { ...mark, id: 'partial', sample: false, recordingId: 'rec-1' },
    ]);
    const sent = (rpc.mock.calls[0]?.[1] as { annotations: object[] }).annotations;
    expect(sent[0]).toMatchObject({ recordingId: 'rec-1', frameIndex: 12 });
    expect(sent[1]).not.toHaveProperty('recordingId');
    rpc.mockResolvedValue({ annotations: [{ ...mark, recordingId: 'rec-1', frameIndex: 12, template: 'x.png' }] });
    const [loaded] = await loadTrainingAnnotations('device', '目标');
    expect(loaded).toMatchObject({ recordingId: 'rec-1', frameIndex: 12 });
    expect(loaded).not.toHaveProperty('template');
  });
  it('restores training data with explicit non-reference role and independent ids', async () => {
    rpc.mockResolvedValue({ annotations: [mark] });
    const loaded = await loadTrainingAnnotations('device', '目标');
    expect(loaded[0]).toMatchObject({ sample: false, enabled: true, id: 'annotation-0' });
  });
  it('only uses complete text references and trims their labels and descriptions', () => {
    expect(
      validTextPrompts([
        { label: ' 按钮 ', text: ' red start button ' },
        { label: '', text: 'thing' },
        { label: 'bad', text: ' ' },
      ]),
    ).toEqual([{ label: '按钮', text: 'red start button' }]);
  });
});
