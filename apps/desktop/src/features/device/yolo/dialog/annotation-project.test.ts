import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@/lib/rpc/transport', () => ({ rpc: vi.fn() }));
vi.mock('@/lib/window/native-dialog', () => ({ pickDirectoryResult: vi.fn() }));
vi.mock('@/components/ConfirmAction', () => ({ confirmAction: vi.fn().mockResolvedValue(true) }));

import { invoke } from '@tauri-apps/api/core';
import { rpc } from '@/lib/rpc/transport';
import { useYoloProject, type YoloProjectDeps } from './use-yolo-project';
import {
  packAnnotationProject,
  unpackAnnotationProject,
  type AnnotationProjectState,
} from './annotation-project';

const state: AnnotationProjectState = {
  takes: [{ id: 'take-1', recordingId: 'old', label: '录像', indices: [10, 30], createdAt: 1 }],
  activeTakeId: 'take-1',
  label: '敌人',
  markLabel: '按钮',
  marks: [
    {
      id: 'm700',
      recordingId: 'old',
      frameIndex: 10,
      rect: [0.1, 0.1, 0.2, 0.2],
      label: '敌人',
      enabled: false,
      color: '#fff',
      image: 'data:image/jpeg;base64,a',
      width: 100,
      height: 100,
    },
  ],
  candidates: [
    {
      targetId: 'target',
      recordingId: 'old',
      index: 30,
      image: 'data:image/jpeg;base64,a',
      width: 100,
      height: 100,
      dets: [{ class: '按钮', bbox: [0, 0, 10, 10], conf: 0.8 }],
    },
  ],
};
describe('local annotation project codec', () => {
  it('preserves pending AI boxes on a frozen image without inventing recording metadata', () => {
    const candidate = { ...state.candidates[0]! };
    delete candidate.recordingId;
    delete candidate.index;
    const packed = packAnnotationProject({ ...state, candidates: [candidate] });
    const restored = unpackAnnotationProject(packed, { old: 'new' });
    expect(restored.candidates[0]).toMatchObject(candidate);
    expect(restored.candidates[0]).not.toHaveProperty('recordingId');
    expect(restored.candidates[0]).not.toHaveProperty('index');
  });
  it('writes v2 draft references and annotations separately with shared images and text prompts', () => {
    const packed = packAnnotationProject({
      ...state,
      marks: [state.marks[0]!, { ...state.marks[0]!, id: 'annotation', sample: false }],
      textPrompts: [{ label: '敌人', text: '红色敌人' }],
    });
    expect(packed.version).toBe(2);
    expect(packed).not.toHaveProperty('marks');
    expect(packed.samples).toEqual([expect.objectContaining({ id: 'm700', sample: true, image: 0 })]);
    expect(packed.annotations).toEqual([
      expect.objectContaining({ id: 'annotation', sample: false, image: 0 }),
    ]);
    expect(packed.images).toHaveLength(1);
    expect(unpackAnnotationProject(packed, { old: 'new' })).toMatchObject({
      textPrompts: [{ label: '敌人', text: '红色敌人' }],
      marks: [expect.objectContaining({ sample: true }), expect.objectContaining({ sample: false })],
    });
  });
  it('migrates v1 flags without guessing the role from recording metadata', () => {
    const packed = packAnnotationProject(state);
    const legacy = {
      ...packed,
      version: 1,
      marks: [
        { ...packed.samples[0]!, id: 'implicit', sample: undefined },
        { ...packed.samples[0]!, id: 'sample', sample: true },
        { ...packed.samples[0]!, id: 'annotation', sample: false },
      ],
    };
    const restored = unpackAnnotationProject(legacy, { old: 'new' });
    expect(restored.textPrompts).toEqual([]);
    expect(restored.marks[0]).toMatchObject({ recordingId: 'new' });
    expect(restored.marks[0]!.sample).toBeUndefined();
    const migrated = packAnnotationProject(restored);
    expect(migrated.samples.map((mark) => mark.id)).toEqual(['implicit', 'sample']);
    expect(migrated.annotations.map((mark) => mark.id)).toEqual(['annotation']);
  });
  it('rejects mixed v2 marks, invalid partition flags, text prompt types and duplicate IDs', () => {
    const packed = packAnnotationProject(state);
    const badProjects = [
      { ...packed, marks: [] },
      { ...packed, samples: [{ ...packed.samples[0], sample: false }] },
      { ...packed, samples: [{ ...packed.samples[0], sample: undefined }] },
      { ...packed, annotations: [{ ...packed.samples[0], sample: true }] },
      { ...packed, annotations: [{ ...packed.samples[0], sample: false }] },
      { ...packed, textPrompts: undefined },
      { ...packed, textPrompts: [null] },
      { ...packed, textPrompts: [{ label: '敌人', text: 12 }] },
      { ...packed, textPrompts: [{ label: null, text: '敌人' }] },
    ];
    for (const project of badProjects) {
      expect(() => unpackAnnotationProject(project, { old: 'new' })).toThrow();
    }
  });
  it('defaults optional state text prompts to an empty v2 partition without requiring takes', () => {
    const packed = packAnnotationProject({ ...state, takes: [], marks: [], candidates: [] });
    expect(packed.textPrompts).toEqual([]);
    expect(unpackAnnotationProject(packed, {}).textPrompts).toEqual([]);
  });
  it('deduplicates 700 shared images and restores marks pending review and sparse takes with fresh recording ids', () => {
    const packed = packAnnotationProject({
      ...state,
      marks: Array.from({ length: 700 }, (_, i) => ({ ...state.marks[0]!, id: `m${i + 1}` })),
    });
    expect(packed.images).toHaveLength(1);
    const result = unpackAnnotationProject(packed, { old: 'new' });
    expect(result.marks).toHaveLength(700);
    expect(result.marks[0]).toEqual(
      expect.objectContaining({ image: state.marks[0]!.image, enabled: false, recordingId: 'new' }),
    );
    expect(result.takes[0]!.indices).toEqual([10, 30]);
    expect(result.candidates[0]!.recordingId).toBe('new');
  });
  it('rejects invalid images geometry and absent recording mapping', () => {
    const packed = packAnnotationProject(state);
    expect(() => unpackAnnotationProject(packed, {})).toThrow();
    expect(() =>
      unpackAnnotationProject({ ...packed, images: ['file:///secret'] }, { old: 'new' }),
    ).toThrow();
    expect(() =>
      unpackAnnotationProject(
        { ...packed, samples: [{ ...packed.samples[0], rect: [0, 0, 2, 1] }] },
        { old: 'new' },
      ),
    ).toThrow();
    expect(() => unpackAnnotationProject({ version: 99 }, {})).toThrow();
  });
});

function projectDeps(overrides: Partial<YoloProjectDeps> = {}): YoloProjectDeps {
  return {
    deviceId: 'device',
    isEditMode: true,
    editLabel: '敌人',
    label: '敌人',
    markLabel: '按钮',
    recording: false,
    running: false,
    assistBusy: false,
    takes: [],
    activeTakeId: null,
    marks: [],
    candidateCount: 0,
    candidatesRef: { current: [] },
    sessionRef: { current: 1 },
    takingRef: { current: null },
    showFrame: vi.fn(),
    restoreTakes: vi.fn(),
    restoreMarks: vi.fn(),
    stageCandidates: vi.fn(),
    restoreTextPrompts: vi.fn(),
    restoreLabel: vi.fn(),
    restoreMarkLabel: vi.fn(),
    clearSelection: vi.fn(),
    clearPreview: vi.fn(),
    clearSnapshot: vi.fn(),
    setCursor: vi.fn(),
    setFollowing: vi.fn(),
    setPlaying: vi.fn(),
    ...overrides,
  };
}

describe('local annotation project lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('auto-restores only annotations alongside the newest recognizer samples without ID collisions', async () => {
    vi.mocked(invoke).mockResolvedValue('project-dir');
    const saved = packAnnotationProject({
      ...state,
      marks: [state.marks[0]!, { ...state.marks[0]!, id: 'm1', sample: false }],
      textPrompts: [{ label: 'old', text: 'old reference' }],
    });
    vi.mocked(rpc).mockResolvedValue({ project: saved, recordingIds: { old: 'new' } });
    const freshSample = { ...state.marks[0]!, id: 'm1', label: 'new reference' };
    const deps = projectDeps({
      marks: [state.marks[0]!],
      getSampleMarks: () => [freshSample, { ...freshSample, id: 'other-annotation', sample: false }],
    });
    const { result } = renderHook(() => useYoloProject(deps));
    await act(async () => {
      await result.current.restoreProject();
    });
    expect(deps.restoreMarks).toHaveBeenCalledWith([
      freshSample,
      expect.objectContaining({ id: 'm1-annotation-1', sample: false, recordingId: 'new' }),
    ]);
    expect(deps.restoreTextPrompts).not.toHaveBeenCalled();
  });

  it('editing keeps the recognizer name and renames stale draft-default categories', async () => {
    vi.mocked(invoke).mockResolvedValue('project-dir');
    const saved = packAnnotationProject({
      ...state,
      label: '样本',
      markLabel: '样本',
      marks: [{ ...state.marks[0]!, id: 'a1', label: '样本', sample: false }],
    });
    vi.mocked(rpc).mockResolvedValue({ project: saved, recordingIds: { old: 'new' } });
    const deps = projectDeps({ editLabel: '按钮', label: '按钮', getSampleMarks: () => [] });
    const { result } = renderHook(() => useYoloProject(deps));
    await act(async () => {
      await result.current.restoreProject();
    });
    expect(deps.restoreLabel).not.toHaveBeenCalled();
    expect(deps.restoreMarkLabel).toHaveBeenCalledWith('按钮');
    expect(deps.restoreMarks).toHaveBeenCalledWith([expect.objectContaining({ id: 'a1', label: '按钮' })]);
  });

  it('prefers samples supplied by detail loading before React rerenders', async () => {
    vi.mocked(invoke).mockResolvedValue('project-dir');
    vi.mocked(rpc).mockResolvedValue({ project: packAnnotationProject(state), recordingIds: { old: 'new' } });
    const freshSample = { ...state.marks[0]!, id: 'fresh-detail' };
    const deps = projectDeps({ getSampleMarks: () => [state.marks[0]!] });
    const { result } = renderHook(() => useYoloProject(deps));
    await act(async () => {
      await result.current.restoreProject([
        freshSample,
        { ...freshSample, id: 'engine-annotation', sample: false },
      ]);
    });
    expect(deps.restoreMarks).toHaveBeenCalledWith([freshSample]);
  });

  it('uses current marks as automatic restoration fallback and fully restores manual project references', async () => {
    vi.mocked(invoke).mockResolvedValue('project-dir');
    const saved = packAnnotationProject({ ...state, textPrompts: [{ label: 'saved', text: 'reference' }] });
    vi.mocked(rpc).mockResolvedValue({ project: saved, recordingIds: { old: 'new' } });
    const currentSample = { ...state.marks[0]!, id: 'new-sample' };
    const deps = projectDeps({ marks: [currentSample] });
    const { result } = renderHook(() => useYoloProject(deps));
    await act(async () => {
      await result.current.restoreProject();
    });
    expect(deps.restoreMarks).toHaveBeenLastCalledWith([currentSample]);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await act(async () => {
      await result.current.openLocalProject();
    });
    expect(deps.restoreMarks).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: 'm700', sample: true, recordingId: 'new' }),
    ]);
    expect(deps.restoreTextPrompts).toHaveBeenCalledWith([{ label: 'saved', text: 'reference' }]);
  });

  it.each(['marks', 'text'] as const)(
    'automatically persists %s-only drafts without a recording take',
    async (kind) => {
      vi.mocked(invoke).mockResolvedValue('project-dir');
      vi.mocked(rpc).mockResolvedValue({});
      const deps = projectDeps({
        marks: kind === 'marks' ? [{ ...state.marks[0]!, recordingId: undefined }] : [],
        textPrompts: kind === 'text' ? [{ label: '敌人', text: 'red enemy' }] : [],
      });
      const { result } = renderHook(() => useYoloProject(deps));
      await act(async () => {
        expect(await result.current.persistRecognizerProject('敌人')).toBe('project-dir');
      });
      expect(rpc).toHaveBeenCalledWith(
        'annotationProject.save',
        expect.objectContaining({
          recordingIds: [],
          project: expect.objectContaining({
            version: 2,
            textPrompts: deps.textPrompts,
            samples: kind === 'marks' ? [expect.objectContaining({ id: 'm700' })] : [],
            annotations: [],
          }) as unknown,
        }),
      );
    },
  );
});
