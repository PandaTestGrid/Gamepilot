import { describe, expect, it } from 'vitest';

import { decodeDepth } from './depth';

describe('depth RPC 解码', () => {
  it('base64 float32 小端解成数组并校验尺寸', () => {
    const values = new Float32Array([0, 0.5, 1, 0.25]);
    const base64 = btoa(String.fromCharCode(...new Uint8Array(values.buffer)));
    expect(Array.from(decodeDepth(base64, 2, 2))).toEqual([0, 0.5, 1, 0.25]);
    expect(() => decodeDepth(base64, 3, 2)).toThrow('深度图尺寸不符');
  });
});
