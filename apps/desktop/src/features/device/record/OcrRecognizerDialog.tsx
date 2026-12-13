/**
 * 文字识别（OCR）识别器的录制草稿。
 *
 * 它和「图像模板」是同一层的东西 —— 都是**识别器**，都能被步骤/条件/点击目标引用，
 * 只是"怎么认"不同：模板认这张图，OCR 认框里的字。所以入口放在素材区/工具栏的
 * 「文字识别」，不再塞进图像模板的录制浮层里（同一个浮层两种语义，表单会越来越长）。
 *
 * 框选交互仍由画面栏负责（`DraftSelectionBox`）；这里只填识别本身的参数。
 * 与 `RecordOverlay` 共用的草稿状态/字段见 `draft-recognizer.ts` 与 `DraftRecognizerFields.tsx`；
 * 本表单的专属区只有「要识别的文字 + 包含/相等」。
 */
import { ScanText } from 'lucide-react';
import { type ReactNode } from 'react';

import {
  DraftDialogActions,
  PickSizeField,
  RegisterFields,
  ThresholdField,
} from '@/features/device/record/DraftRecognizerFields';
import { type DraftAnchor, DraftOverlayShell, Field } from '@/features/device/record/DraftOverlayShell';
import { useDraftRecognizer } from '@/features/device/record/draft-recognizer';

export function OcrRecognizerDialog({
  deviceId,
  anchor,
}: {
  deviceId: string;
  anchor?: DraftAnchor | null;
}): ReactNode {
  const recognizer = useDraftRecognizer(deviceId);
  if (!recognizer) {
    return null;
  }
  const { draft, graph, flowMode, isPick, draftPickPx, updateDraft, setPickSize, commitDraft, cancelDraft } =
    recognizer;

  const text = draft.text ?? '';
  const canSave = text.trim().length > 0;
  // OCR 比模板多一行「要识别的文字」、少一行「识别方式」；点选时多一行范围
  const panelH = isPick ? (flowMode ? 260 : 360) : flowMode ? 210 : 310;

  return (
    <DraftOverlayShell
      testId="ocr-recognizer-dialog"
      anchor={anchor}
      panelH={panelH}
      icon={<ScanText className="size-3.5" />}
      title="文字识别"
      sizeText={
        isPick
          ? `${draftPickPx}×${draftPickPx} px`
          : `${draft.rect[2].toFixed(2)}×${draft.rect[3].toFixed(2)}`
      }
      onCancel={cancelDraft}
      onSubmit={() => {
        if (canSave) {
          commitDraft();
        }
      }}
    >
      <Field label="名称">
        <input
          value={draft.label}
          placeholder="给这个识别器起个名字"
          onChange={(event) => updateDraft({ label: event.target.value })}
          className="h-6 w-full rounded-sm border border-line bg-canvas px-1.5 text-body focus:border-brand focus:outline-none"
        />
        <p className="mt-1 text-[10px] leading-snug text-faint">
          名称只用于素材区和步骤里指代它；真正要认的字填在下面。
        </p>
      </Field>

      <Field label="要识别的文字">
        <div className="flex items-center gap-1">
          <input
            data-testid="draft-ocr-text"
            autoFocus
            value={text}
            placeholder="例如：领取奖励"
            onChange={(event) => updateDraft({ text: event.target.value })}
            className="h-6 min-w-0 flex-1 rounded-sm border border-line bg-canvas px-1.5 text-body focus:border-brand focus:outline-none"
          />
          <select
            data-testid="draft-ocr-mode"
            value={draft.ocrMode ?? 'contains'}
            onChange={(event) =>
              updateDraft({ ocrMode: event.target.value === 'equals' ? 'equals' : 'contains' })
            }
            title="包含：识别到的文字里有关键字就算命中；相等：整段文字完全一致"
            className="h-6 shrink-0 rounded-sm border border-line bg-canvas px-1 text-badge text-fg focus:border-brand focus:outline-none"
          >
            <option value="contains">包含</option>
            <option value="equals">相等</option>
          </select>
        </div>
        {!canSave ? (
          <div className="mt-1 text-[10px] text-pending">填了要识别的文字才能保存</div>
        ) : (
          <p className="mt-1 text-[10px] leading-snug text-faint">
            框住文字出现的位置；整段文案会变时用「包含」只认关键词。
          </p>
        )}
      </Field>

      {isPick && <PickSizeField px={draftPickPx} onChange={setPickSize} />}

      <ThresholdField
        draft={draft}
        label="置信度阈值"
        hint="文字识别的分数整体偏低，0.6 左右通常够用；调高只认更确定的文字。"
      />

      <RegisterFields graph={graph} draft={draft} flowMode={flowMode} />

      <DraftDialogActions
        canSave={canSave}
        saveTitle="先填写要识别的文字"
        onSave={() => {
          if (canSave) {
            commitDraft();
          }
        }}
        onCancel={cancelDraft}
      />
    </DraftOverlayShell>
  );
}
