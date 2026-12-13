import { describe, expect, it } from 'vitest';
import { getYoloeActionStatus } from './yoloe-action-status';

const ready = {
  model: 'yoloe-11s-seg.pt',
  warming: false,
  error: null,
  recording: false,
  hasFrame: true,
  hasTemplates: true,
  hasRecordingFrames: true,
};

describe('getYoloeActionStatus', () => {
  it('allows detection and annotation when all prerequisites are ready', () => {
    expect(getYoloeActionStatus(ready)).toEqual({ detectReason: null, annotateReason: null });
  });

  it.each([
    {
      name: 'missing model takes priority over every other blocker',
      input: { model: '', error: '加载失败', warming: true, recording: true, hasFrame: false, hasTemplates: false, hasRecordingFrames: false },
      reason: '未选择 YOLOE 辅助模型',
    },
    {
      name: 'load error takes priority over warming and media blockers',
      input: { error: '权重文件损坏', warming: true, recording: true, hasFrame: false, hasTemplates: false, hasRecordingFrames: false },
      reason: 'YOLOE 加载失败：权重文件损坏',
    },
    {
      name: 'warming takes priority over recording and media blockers',
      input: { warming: true, recording: true, hasFrame: false, hasTemplates: false, hasRecordingFrames: false },
      reason: 'YOLOE 模型加载中…',
    },
    {
      name: 'recording takes priority over missing frame and references',
      input: { recording: true, hasFrame: false, hasTemplates: false, hasRecordingFrames: false },
      reason: '请先停止录制',
    },
    {
      name: 'missing current frame takes priority over missing references',
      input: { hasFrame: false, hasTemplates: false, hasRecordingFrames: false },
      reason: '请先选择待检测的图片或录像帧',
    },
    {
      name: 'missing references takes priority over missing recording frames',
      input: { hasTemplates: false, hasRecordingFrames: false },
      reason: '请启用样本类别或添加文字提示',
    },
  ])('$name', ({ input, reason }) => {
    expect(getYoloeActionStatus({ ...ready, ...input })).toEqual({
      detectReason: reason,
      annotateReason: reason,
    });
  });

  it('allows current-frame detection without recording frames but blocks annotation', () => {
    expect(getYoloeActionStatus({ ...ready, hasRecordingFrames: false })).toEqual({
      detectReason: null,
      annotateReason: '请先选择待标注的图片或录像',
    });
  });
});
