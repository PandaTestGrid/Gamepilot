import { afterEach, expect, it, vi } from 'vitest';
import { depthPreviewFrame } from './depth-preview-frame';
const snapshot = vi.hoisted(() => vi.fn());
vi.mock('@/lib/rpc/devices', () => ({ fetchFrame: snapshot }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });
it('reuses existing data image without pulling a native frame', async () => {
  expect(await depthPreviewFrame('device', 'data:image/jpeg;base64,abc')).toBe('data:image/jpeg;base64,abc');
  expect(snapshot).not.toHaveBeenCalled();
});
it('copies an existing stream blob without pulling a native frame', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: () => Promise.resolve(new Blob(['abc'], { type: 'image/jpeg' })) }));
  expect(await depthPreviewFrame('device', 'blob:stream')).toBe('data:image/jpeg;base64,YWJj');
  expect(snapshot).not.toHaveBeenCalled();
});
it('never retries an expired stream snapshot through native pulling', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('revoked')));
  await expect(depthPreviewFrame('device', 'blob:expired')).rejects.toThrow('revoked');
  expect(snapshot).not.toHaveBeenCalled();
});
it('uses binary snapshot and async browser encoding', async () => {
  snapshot.mockResolvedValue(new Uint8Array([1, 2, 3]).buffer);
  expect(await depthPreviewFrame('device')).toBe('data:image/jpeg;base64,AQID');
  expect(snapshot).toHaveBeenCalledWith('device');
});
it('does not encode an unavailable frame', async () => {
  snapshot.mockResolvedValue(null);
  expect(await depthPreviewFrame('device')).toBeNull();
});
