interface YoloeActionInput {
  model: string;
  warming: boolean;
  error: string | null;
  recording: boolean;
  hasFrame: boolean;
  hasTemplates: boolean;
  hasRecordingFrames: boolean;
}

/** Keep action availability and its visible explanation on the same decision path. */
export function getYoloeActionStatus(input: YoloeActionInput): {
  detectReason: string | null;
  annotateReason: string | null;
} {
  let reason: string | null = null;
  if (!input.model.trim()) reason = '未选择 YOLOE 辅助模型';
  else if (input.error) reason = `YOLOE 加载失败：${input.error}`;
  else if (input.warming) reason = 'YOLOE 模型加载中…';
  else if (input.recording) reason = '请先停止录制';
  else if (!input.hasFrame) reason = '请先选择待检测的图片或录像帧';
  else if (!input.hasTemplates) reason = '请启用样本类别或添加文字提示';
  return {
    detectReason: reason,
    annotateReason: reason ?? (input.hasRecordingFrames ? null : '请先选择待标注的图片或录像'),
  };
}
