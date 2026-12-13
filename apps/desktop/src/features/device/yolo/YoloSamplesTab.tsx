/**
 * 「样本」页签：类别文件夹（样本挂在类别下）→ 检测配置，底栏是检测与保存。
 * 样本是自动化与智能标注的参考；这里不出现训练标注列表。
 */
import type { ReactNode } from 'react';

import { SampleCategoryTree } from '@/features/device/annotate/SampleCategoryTree';
import { YoloDetectConfig } from '@/features/device/yolo/YoloDetectConfig';
import { YoloDetectFooter } from '@/features/device/yolo/YoloDetectFooter';
import type { YoloSettingsPanelProps } from '@/features/device/yolo/YoloSettingsPanel';

export function YoloSamplesTab({
  props,
  showCategories,
  hasReferences,
  onOpenSelector,
  children,
}: {
  readonly props: YoloSettingsPanelProps;
  /** detect（训练模型）检测模式没有类别文件夹。 */
  readonly showCategories: boolean;
  readonly hasReferences: boolean;
  readonly onOpenSelector: () => void;
  /** 页签上方的固定内容（当前模型行、页签条）。 */
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <>
      <div data-testid="yolo-panel-fixed-header" className="flex shrink-0 flex-col gap-2 border-b border-line p-2 empty:hidden">{children}</div>
      <div data-testid="yolo-panel-scroll-content" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div role="tabpanel" aria-label="样本" className="flex min-w-0 flex-col">
          {showCategories ? <SampleCategoryTree props={props} /> : null}
          <YoloDetectConfig props={props} onOpenSelector={onOpenSelector} />
        </div>
      </div>
      <YoloDetectFooter
        props={props}
        hasReferences={hasReferences}
        showSampleCapture={showCategories}
      />
    </>
  );
}
