/**
 * Jev 积木的字段补丁类型与纯函数（从 `use-jev-editor` 拆出）。
 *
 * 只做「按积木类型浅合并 patch」，不碰状态、不碰保存；编辑器与详情面板共用。
 */
import type {
  JevActionKind,
  JevBlock,
  JevDirectionKind,
  JevFromKind,
  JevQuestionMode,
  JevTargetKind,
  JevToKind,
} from '@/lib/jev/jev-compile';
import type { JevChoiceOption, JevSwipeDirection } from '@/lib/jev/types';

export type JevLoadState = 'loading' | 'ready';

export type JevQuestionPatch = Partial<{
  description: string;
  instructions: string;
  mode: JevQuestionMode;
  optionsKind: 'fixed' | 'elements';
  options: readonly JevChoiceOption[];
}>;

export type JevActionPatch = Partial<{
  description: string;
  actionKind: JevActionKind;
  label: string;
  targetKind: JevTargetKind;
  targetLabel: string;
  x: number;
  y: number;
  directionKind: JevDirectionKind;
  direction: JevSwipeDirection;
  fromKind: JevFromKind;
  fromX: number;
  fromY: number;
  toKind: JevToKind;
  toX: number;
  toY: number;
  ms: number;
}>;

export type JevStopPatch = Partial<{ threshold: number; description: string }>;

export function patchQuestion(block: JevBlock, patch: JevQuestionPatch): JevBlock {
  if (block.kind !== 'question') {
    return block;
  }
  return { ...block, ...patch };
}

export function patchAction(block: JevBlock, patch: JevActionPatch): JevBlock {
  if (block.kind !== 'action') {
    return block;
  }
  return { ...block, ...patch };
}

export function patchStop(block: JevBlock, patch: JevStopPatch): JevBlock {
  if (block.kind !== 'stop') {
    return block;
  }
  return { ...block, ...patch };
}
