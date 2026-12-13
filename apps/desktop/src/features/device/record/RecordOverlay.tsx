/**
 * 录制草稿表单（DESIGN.md §4.4 第 ②~③ 步）：**图像模板**。
 *
 * 步骤链工作流：只注册识别器 + 素材（供点击/等待模块选用 `rec`）。
 * 旧状态图：仍可挂 enter / 动作目标 / 归属节点。
 *
 * 「文字识别」是另一种识别器，表单在 `OcrRecognizerDialog`（入口在素材区和录制工具栏），
 * 这里只保留图像匹配需要的字段，避免同一个浮层同时讲两套语义。
 * 与 OCR 表单共用的草稿状态/字段见 `draft-recognizer.ts` 与 `DraftRecognizerFields.tsx`；
 * 本表单的专属区只有「名称 + OCR 识别按钮 + 下载进度」。
 */
import { Loader2, MousePointerSquareDashed, ScanLine, ScanText } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';

import {
  DraftDialogActions,
  PickSizeField,
  RegisterFields,
  ThresholdField,
} from '@/features/device/record/DraftRecognizerFields';
import { type DraftAnchor, DraftOverlayShell, Field } from '@/features/device/record/DraftOverlayShell';
import { useDraftRecognizer } from '@/features/device/record/draft-recognizer';
import { cn } from '@/lib/utils';
import { useOcrStore } from '@/stores/ocr.store';

export function RecordOverlay({
  deviceId,
  anchor,
}: {
  deviceId: string;
  anchor?: DraftAnchor | null;
}): ReactNode {
  const recognizer = useDraftRecognizer(deviceId, { pickByRecordMode: true });
  const ocrStatus = useOcrStore((state) => state.status);
  const recognizing = useOcrStore((state) => state.recognizing);
  const recognizeRegion = useOcrStore((state) => state.recognizeRegion);
  const cancelRecognize = useOcrStore((state) => state.cancelRecognize);
  const [ocrHint, setOcrHint] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  if (!recognizer) {
    return null;
  }
  const { draft, graph, flowMode, isPick, draftPickPx, updateDraft, setPickSize, commitDraft, cancelDraft } =
    recognizer;

  // 去掉「识别方式 / 要识别的文字」两行后的估算高度（只影响浮层往哪边翻）
  const PANEL_H = isPick ? (flowMode ? 240 : 330) : flowMode ? 185 : 275;

  const ModeIcon = isPick ? ScanLine : MousePointerSquareDashed;
  const modeTitle = isPick ? '点选素材' : '框选素材';

  return (
    <DraftOverlayShell
      testId="record-overlay"
      anchor={anchor}
      panelH={PANEL_H}
      icon={<ModeIcon className="size-3.5" />}
      title={modeTitle}
      sizeText={
        isPick
          ? `${draftPickPx}×${draftPickPx} px`
          : `${draft.rect[2].toFixed(2)}×${draft.rect[3].toFixed(2)}`
      }
      onCancel={cancelDraft}
      onSubmit={commitDraft}
    >
      <Field label="名称">
        <div className="flex items-center gap-1">
          <input
            ref={inputRef}
            autoFocus
            value={draft.label}
            placeholder="输入名称或点右侧 OCR"
            onChange={(event) => {
              setOcrHint(null);
              updateDraft({ label: event.target.value });
            }}
            className="h-6 min-w-0 flex-1 rounded-sm border border-line bg-canvas px-1.5 text-body focus:border-brand focus:outline-none"
          />
          <button
            type="button"
            data-testid="draft-ocr-btn"
            disabled={ocrStatus.state === 'downloading'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (recognizing) {
                void cancelRecognize();
                return;
              }
              setOcrHint(null);
              void recognizeRegion(deviceId, draft.rect).then((text) => {
                if (text) {
                  updateDraft({ label: text, newNodeName: text });
                  inputRef.current?.focus();
                  inputRef.current?.select();
                } else {
                  setOcrHint(useOcrStore.getState().lastError ?? '选区内未识别到文字');
                }
              });
            }}
            title={
              ocrStatus.state === 'ready'
                ? 'OCR 识别选区文字并自动填入名称'
                : '首次使用将加载内置 PP-OCRv4 模型，随后识别选区文字填入名称'
            }
            className={cn(
              'flex h-6 shrink-0 items-center gap-1 rounded-sm border px-1.5 text-badge whitespace-nowrap transition-colors',
              recognizing || ocrStatus.state === 'downloading'
                ? 'cursor-wait border-brand/50 bg-brand/15 text-brand'
                : 'border-line bg-raised text-fg hover:border-brand hover:bg-brand/20 hover:text-brand',
            )}
          >
            {recognizing || ocrStatus.state === 'downloading' ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <ScanText className="size-3" />
            )}
            {recognizing ? '停止' : 'OCR'}
          </button>
        </div>
        {ocrStatus.state === 'downloading' && (
          <div
            className="mt-1.5 rounded-sm border border-line bg-canvas p-1.5"
            data-testid="draft-ocr-progress"
          >
            <div className="mb-1 flex items-center justify-between text-[10px] text-dim">
              <span className="truncate">{ocrStatus.stage || '正在加载 OCR 模型…'}</span>
              <span className="ml-1 shrink-0 font-mono text-brand">{Math.round(ocrStatus.progress)}%</span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-raised">
              <div
                className="h-full bg-brand transition-all duration-150"
                style={{ width: `${Math.max(4, Math.min(100, ocrStatus.progress))}%` }}
              />
            </div>
          </div>
        )}
        {ocrHint && ocrStatus.state !== 'downloading' && (
          <div className="mt-1 text-[10px] text-pending">{ocrHint}</div>
        )}
      </Field>

      {isPick && <PickSizeField px={draftPickPx} onChange={setPickSize} />}

      <ThresholdField draft={draft} label="匹配阈值" />

      <RegisterFields graph={graph} draft={draft} flowMode={flowMode} />

      <DraftDialogActions onSave={commitDraft} onCancel={cancelDraft} />
    </DraftOverlayShell>
  );
}
