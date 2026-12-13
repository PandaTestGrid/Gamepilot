import type { YoloPreviewDet } from '@/lib/rpc';

/** Candidate identity must survive edits and must not shift when a preceding box is deleted. */
export function createCandidateIdentity() {
  const identities = new WeakMap<YoloPreviewDet, string>();
  let sequence = 0;
  const id = (detection: YoloPreviewDet): string => {
    let value = identities.get(detection);
    if (!value) {
      value = String(++sequence);
      identities.set(detection, value);
    }
    return value;
  };
  return {
    id,
    preserve: (previous: YoloPreviewDet, next: YoloPreviewDet): void => {
      identities.set(next, id(previous));
    },
  };
}
