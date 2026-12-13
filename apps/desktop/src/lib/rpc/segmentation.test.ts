import { expect, it, vi } from 'vitest';
const transport = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('./transport', () => transport);
import { segmentationEstimate, segmentationRelease, segmentationStatus } from './segmentation';
it('serializes consumers, cleanup and status on the shared worker', async () => {
  let finish!: (value: unknown) => void;
  transport.rpc.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue({});
  const first = segmentationEstimate({ image: 'frame', targetId: 'preview', mode: 'yoloe', textPrompts: [], examples: [], conf: .1 });
  const release = segmentationRelease();
  const status = segmentationStatus();
  await Promise.resolve(); await Promise.resolve();
  expect(transport.rpc).toHaveBeenCalledTimes(1);
  finish({}); await first; await release; await status;
  expect(transport.rpc.mock.calls.map(call => call[0])).toEqual(['segmentation.estimate', 'segmentation.release', 'segmentation.status']);
});
it('continues after a rejected operation', async () => {
  transport.rpc.mockRejectedValueOnce(new Error('failed')).mockResolvedValue({});
  await expect(segmentationStatus()).rejects.toThrow('failed');
  await expect(segmentationRelease()).resolves.toEqual({});
});
