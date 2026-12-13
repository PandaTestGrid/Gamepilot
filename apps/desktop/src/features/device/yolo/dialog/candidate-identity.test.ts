import { expect, it } from 'vitest';
import { createCandidateIdentity } from './candidate-identity';
import type { YoloPreviewDet } from '@/lib/rpc';

it('deleting a preceding candidate never reuses its identity; editing retains identity', () => {
  const identity = createCandidateIdentity();
  const first: YoloPreviewDet = { class: '金币', conf: 1, bbox: [0, 0, 10, 10] };
  const second: YoloPreviewDet = { ...first, bbox: [20, 20, 30, 30] };
  const firstId = identity.id(first);
  const secondId = identity.id(second);
  const remaining = [first, second].filter((item) => item !== first);
  expect(identity.id(remaining[0]!)).toBe(secondId);
  expect(secondId).not.toBe(firstId);
  const edited: YoloPreviewDet = { ...second, class: '宝箱' };
  identity.preserve(second, edited);
  expect(identity.id(edited)).toBe(secondId);
  expect(identity.id({ ...second })).not.toBe(secondId);
});
