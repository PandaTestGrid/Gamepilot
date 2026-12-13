import { confirmAction } from '@/components/ConfirmAction';
/**
 * 本地标注项目：保存录像、草稿图片/文字参考与独立标注分区（不直接用于训练）。
 *
 * 单独成模块（而不是塞进 use-yolo-dialog）：这里只管“保存/打开/恢复”这一件事，
 * 弹窗其余状态仍由 use-yolo-dialog 编排。
 */
import { invoke } from '@tauri-apps/api/core';
import { useState, type RefObject } from 'react';

import type { RecordingTake } from '@/features/device/yolo/YoloMediaPanels';
import type { FrameSource } from '@/features/device/yolo/dialog/types';
import { isUnknownMethodError } from '@/lib/engine/engine-methods';
import { messageOf } from '@/lib/errors';
import { pickDirectoryResult } from '@/lib/window/native-dialog';
import { rpc } from '@/lib/rpc/transport';
import type { YoloTextPrompt } from '@/lib/rpc/recognizers';

import { packAnnotationProject, unpackAnnotationProject, type ReviewFrame } from './annotation-project';
import type { ExampleMark } from './types';

export interface YoloProjectDeps {
  deviceId: string;
  isEditMode: boolean;
  editLabel: string | null;
  label: string;
  markLabel: string;
  recording: boolean;
  running: boolean;
  assistBusy: boolean;
  takes: readonly RecordingTake[];
  activeTakeId: string | null;
  marks: readonly ExampleMark[];
  textPrompts?: readonly YoloTextPrompt[];
  /** 读取 detail 恢复后的最新样本，避免异步打开项目时使用旧闭包。 */
  getSampleMarks?: () => ExampleMark[];
  restoreTextPrompts?: (prompts: YoloTextPrompt[]) => void;
  candidateCount: number;
  candidatesRef: RefObject<ReviewFrame[]>;
  sessionRef: RefObject<number>;
  takingRef: RefObject<RecordingTake | null>;
  showFrame: (absolute: number, source: FrameSource, recordingIdOverride?: string) => Promise<void>;
  restoreTakes: (takes: RecordingTake[], activeId: string | null) => void;
  restoreMarks: (marks: ExampleMark[]) => void;
  stageCandidates: (frames: ReviewFrame[]) => void;
  restoreLabel: (label: string | null) => void;
  restoreMarkLabel: (label: string) => void;
  clearSelection: () => void;
  clearPreview: () => void;
  clearSnapshot: () => void;
  setCursor: (position: number) => void;
  setFollowing: (value: boolean) => void;
  setPlaying: (value: boolean) => void;
}

export interface YoloProjectModel {
  projectPath: string;
  setProjectPath: (path: string) => void;
  projectBusy: boolean;
  projectMessage: string;
  chooseProjectDirectory: () => Promise<void>;
  saveLocalProject: () => Promise<void>;
  openLocalProject: () => Promise<void>;
  persistRecognizerProject: (name: string) => Promise<string | null>;
  restoreProject: (samples?: readonly ExampleMark[]) => Promise<void>;
}

export function useYoloProject(deps: YoloProjectDeps): YoloProjectModel {
  const {
    deviceId,
    isEditMode,
    editLabel,
    label,
    markLabel,
    recording,
    running,
    assistBusy,
    takes,
    activeTakeId,
    marks,
    textPrompts,
    getSampleMarks,
    restoreTextPrompts,
    candidateCount,
    candidatesRef,
    sessionRef,
    takingRef,
    showFrame,
    restoreTakes,
    restoreMarks,
    stageCandidates,
    restoreLabel,
    restoreMarkLabel,
    clearSelection,
    clearPreview,
    clearSnapshot,
    setCursor,
    setFollowing,
    setPlaying,
  } = deps;
  const [projectPath, setProjectPath] = useState('');
  const [projectBusy, setProjectBusy] = useState(false);
  const [projectMessage, setProjectMessage] = useState('');

  const directoryFor = async (name: string): Promise<string | null> => {
    try {
      return await invoke<string>('annotation_project_dir', { deviceId, label: name });
    } catch {
      return null;
    }
  };
  const busyNow = (): boolean => projectBusy || recording || assistBusy || running;

  const persistRecognizerProject = async (name: string): Promise<string | null> => {
    if (!name || recording) return null;
    const dir = await directoryFor(name);
    if (!dir) return null;
    const project = packAnnotationProject({
      takes: [...takes],
      activeTakeId,
      marks: [...marks],
      textPrompts: [...(textPrompts ?? [])],
      candidates: candidatesRef.current,
      label: name,
      markLabel,
    });
    await rpc('annotationProject.save', {
      deviceId,
      path: dir,
      recordingIds: takes.map((take) => take.recordingId),
      project,
    });
    setProjectPath(dir);
    return dir;
  };

  const chooseProjectDirectory = async (): Promise<void> => {
    const picked = await pickDirectoryResult('选择本地标注项目文件夹（新项目请选择空文件夹）');
    if (picked.kind === 'picked') setProjectPath(picked.path);
    else if (picked.kind === 'unavailable')
      setProjectMessage('无法打开目录选择器，请在输入框填写本地绝对路径');
  };

  const saveLocalProject = async (): Promise<void> => {
    if (busyNow() || !projectPath.trim()) return;
    const epoch = sessionRef.current;
    setProjectBusy(true);
    setPlaying(false);
    setProjectMessage('正在将录像和标注写入本地…');
    try {
      const project = packAnnotationProject({
        takes: [...takes],
        activeTakeId,
        marks: [...marks],
        textPrompts: [...(textPrompts ?? [])],
        candidates: candidatesRef.current,
        label,
        markLabel,
      });
      await rpc('annotationProject.save', {
        deviceId,
        path: projectPath.trim(),
        recordingIds: takes.map((take) => take.recordingId),
        project,
      });
      if (epoch === sessionRef.current)
        setProjectMessage('已保存到本地；关闭应用后仍可重新打开。后续修改请再次保存。');
    } catch (error) {
      if (epoch === sessionRef.current)
        setProjectMessage(
          isUnknownMethodError(messageOf(error))
            ? '当前引擎尚不支持本地项目。请勿重启丢失当前临时录像；需要先保留当前工作后更新引擎。'
            : `本地保存失败：${messageOf(error)}（当前工作未清除）`,
        );
    } finally {
      setProjectBusy(false);
    }
  };

  const applyProject = async (
    path: string,
    message: string,
    epoch: number,
    preserveSamples = false,
    loadedSamples?: readonly ExampleMark[],
  ): Promise<void> => {
    const result = await rpc<{ project: unknown; recordingIds: Record<string, string> }>(
      'annotationProject.open',
      { deviceId, path },
    );
    if (epoch !== sessionRef.current) return;
    const project = unpackAnnotationProject(result.project, result.recordingIds);
    stageCandidates(project.candidates);
    restoreTakes(project.takes, project.activeTakeId);
    if (preserveSamples) {
      // 编辑已有识别器：名字以识别器为准。草稿里还挂着旧默认名（如「样本」）的标注/类别
      // 跟着改成当前识别器名，否则会多出一个旧名字的类别文件夹，看起来像在新建。
      const current = editLabel?.trim() ?? '';
      const stale = project.label.trim();
      const rename = (name: string): string => (current && name.trim() === stale ? current : name);
      const samples = (loadedSamples ?? getSampleMarks?.() ?? marks).filter((mark) => mark.sample !== false);
      const usedIds = new Set(samples.map((mark) => mark.id));
      const annotations = project.marks
        .filter((mark) => mark.sample === false)
        .map((mark) => {
          let id = mark.id;
          let suffix = 1;
          while (usedIds.has(id)) id = `${mark.id}-annotation-${suffix++}`;
          usedIds.add(id);
          const label = rename(mark.label);
          return id === mark.id && label === mark.label ? mark : { ...mark, id, label };
        });
      restoreMarks([...samples, ...annotations]);
      // 草稿里记的当前类别如果已经没有框（旧默认名、删过的类别），别把它带回来：
      // 它会在类别列表里显示成一个空文件夹，而新画的框也会莫名其妙落进去。
      const known = new Set([...samples, ...annotations].map((mark) => mark.label.trim()));
      const restored = rename(project.markLabel).trim();
      restoreMarkLabel(restored && known.has(restored) ? restored : '');
    } else {
      restoreMarks(project.marks);
      restoreTextPrompts?.(project.textPrompts ?? []);
      restoreLabel(project.label);
      restoreMarkLabel(project.markLabel);
    }
    clearSelection();
    clearPreview();
    clearSnapshot();
    setCursor(0);
    setFollowing(false);
    setPlaying(false);
    setProjectMessage(message);
    // 等 take 身份重置后再显示第一帧，避免用旧的录像上下文取图。
    window.setTimeout(() => {
      if (epoch !== sessionRef.current) return;
      const current = takingRef.current;
      const first = current?.indices[0];
      if (current && first !== undefined) void showFrame(first, 'seek', current.recordingId);
    }, 0);
  };

  const openLocalProject = async (): Promise<void> => {
    if (busyNow() || !projectPath.trim()) return;
    if (
      (takes.length || marks.length || textPrompts?.length || candidateCount) &&
      !(await confirmAction({ title: '打开本地项目？', message: '打开本地项目将替换当前临时工作。请先保存当前项目，是否继续？', confirmLabel: '打开并替换' }))
    )
      return;
    const epoch = sessionRef.current;
    setProjectBusy(true);
    setPlaying(false);
    setProjectMessage('正在打开本地标注项目…');
    try {
      await applyProject(projectPath.trim(), '本地项目已打开，录像和标注已恢复', epoch);
    } catch (error) {
      if (epoch === sessionRef.current)
        setProjectMessage(
          isUnknownMethodError(messageOf(error))
            ? '当前引擎尚不支持本地项目，请更新引擎后打开'
            : `打开失败：${messageOf(error)}`,
        );
    } finally {
      setProjectBusy(false);
    }
  };

  /** 编辑模式只恢复本地录像/标注；图片和文字参考以刚读到的识别器 detail 为准。 */
  const restoreProject = async (samples?: readonly ExampleMark[]): Promise<void> => {
    if (!isEditMode || !editLabel) return;
    const dir = await directoryFor(editLabel);
    if (!dir) return;
    try {
      await applyProject(
        dir,
        '已恢复本地录像与标注草稿；参考样本保持识别器最新版本，训练需单独发起。',
        sessionRef.current,
        true,
        samples,
      );
      setProjectPath(dir);
    } catch {
      // 还没有本地项目（第一次编辑或已清理）：保持识别器自带示例，不影响正常编辑。
    }
  };

  return {
    projectPath,
    setProjectPath,
    projectBusy,
    projectMessage,
    chooseProjectDirectory,
    saveLocalProject,
    openLocalProject,
    persistRecognizerProject,
    restoreProject,
  };
}
