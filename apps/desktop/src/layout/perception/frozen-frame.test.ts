import { afterEach, expect, it, vi } from 'vitest';
import { freezeCapturedFrame } from './frozen-frame';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it('freezes a JPEG as PNG without resizing annotation coordinates', async () => {
  class ImageStub {
    naturalWidth = 200; naturalHeight = 100; onload: (() => void) | null = null;
    set src(_value: string) { this.onload?.(); }
  }
  vi.stubGlobal('Image', ImageStub);
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,frozen');
  expect(await freezeCapturedFrame({ image: 'data:image/jpeg;base64,input', width: 200, height: 100 }))
    .toEqual({ image: 'data:image/png;base64,frozen', width: 200, height: 100 });
  expect(drawImage).toHaveBeenCalledOnce();
});
it('rejects metadata mismatch rather than saving shifted geometry', async () => {
  class ImageStub {
    naturalWidth = 100; naturalHeight = 100; onload: (() => void) | null = null;
    set src(_value: string) { this.onload?.(); }
  }
  vi.stubGlobal('Image', ImageStub);
  await expect(freezeCapturedFrame({ image: 'input', width: 200, height: 100 })).rejects.toThrow('尺寸与截图不一致');
});
it('rejects oversized capture before decoding', async () => {
  await expect(freezeCapturedFrame({ image: 'input', width: 4096, height: 4096 })).rejects.toThrow('尺寸超出');
});
