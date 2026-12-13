import { fireEvent, screen } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import type { PerceptionObservation, PerceptionProfile } from '@/lib/rpc/nav-perception';
import type { NormRect } from '@/types';

export const DEVICE_ID = 'dev-1';
export const ROI: NormRect = [0.7, 0.02, 0.25, 0.3];
export const EMPTY_PROFILE: PerceptionProfile = { version: 1, revision: 0, mapId: null, deviceId: DEVICE_ID, roi: null, activeTargetId: null, targets: [] };
export const SAMPLE = { id: 's1', image: 'data:image/png;base64,SAMPLE', width: 200, height: 200, polygon: [[0.2, 0.2], [0.6, 0.2], [0.6, 0.6], [0.2, 0.6]] as const, center: [0.4, 0.4] as const, tip: [0.7, 0.4] as const };
export const PROFILE: PerceptionProfile = { ...EMPTY_PROFILE, revision: 3, roi: ROI, activeTargetId: 't1', targets: [{ id: 't1', name: '玩家', samples: [SAMPLE] }] };
export const CANDIDATE = { sampleId: 's1', score: 0.85, center: [0.4, 0.4] as const, tip: [0.7, 0.4] as const, angle: 90, bbox: [0.2, 0.2, 0.4, 0.4] as const };
export const OBSERVATION: PerceptionObservation = { mapId: null, deviceId: DEVICE_ID, profileRevision: 3, targetId: 't1', status: 'matched', image: 'data:image/png;base64,SNAPSHOT', width: 200, height: 200, candidates: [CANDIDATE], selected: CANDIDATE };
export const STREAM_FRAME = { imageUrl: 'data:image/png;base64,STREAM', index: 1, resolution: [1000, 800] as [number, number], node: null, pending: null, tick: 1, fps: 30, captureMs: 1, detections: [] };

/** 在箭头设置画面上画矩形、点方向并确认；调用方负责准备好 save/observe 的 mock。 */
export async function completeArrowSample(user: ReturnType<typeof userEvent.setup>, editor: HTMLElement): Promise<void> {
  vi.spyOn(editor, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, x: 0, y: 0, toJSON: () => ({}) });
  fireEvent.load(editor.querySelector('image')!);
  await user.click(screen.getByRole('button', { name: '矩形' }));
  fireEvent.pointerDown(editor, { clientX: 40, clientY: 40, pointerId: 1, button: 0 });
  fireEvent.pointerMove(editor, { clientX: 120, clientY: 120, pointerId: 1, button: 0 });
  fireEvent.pointerUp(editor, { clientX: 120, clientY: 120, pointerId: 1, button: 0 });
  await user.click(screen.getByRole('button', { name: '方向' }));
  fireEvent.pointerDown(editor, { clientX: 140, clientY: 80, pointerId: 2, button: 0 });
  await user.click(screen.getByRole('button', { name: '确认并测试' }));
}
