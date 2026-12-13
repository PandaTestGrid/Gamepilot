/** Dataset sidebar: categories, current-frame annotations, assist and training actions. */
import { BrainCircuit } from 'lucide-react';
import type { ReactNode } from 'react';

import { AnnotationClasses } from '@/features/device/annotate/AnnotationClasses';
import { DatasetAnnotationList } from '@/features/device/annotate/DatasetAnnotationList';
import type { YoloSettingsPanelProps } from '@/features/device/yolo/YoloSettingsPanel';

export function YoloDatasetTab({
  props,
  onStartTraining,
  children,
}: {
  readonly props: YoloSettingsPanelProps;
  readonly onStartTraining: () => void;
  /** 页签上方的固定内容（当前模型行、页签条）。 */
  readonly children?: ReactNode;
}): ReactNode {
  const {
    marks, selectedMarkId, onJumpToMark, toggleMark, removeMark, setMarkClass,
    running, saveActions,
  } = props;
  const frameMarks = (props.currentFrameMarks ?? marks).filter((mark) => mark.sample === false);
  const classes = [...marks.map((mark) => mark.label), props.markLabel];
  const count = marks.filter((mark) => mark.sample === false && mark.enabled && mark.image && mark.label.trim()).length;
  return (
    <>
      <div data-testid="yolo-panel-fixed-header" className="flex shrink-0 flex-col gap-2 border-b border-line p-2 empty:hidden">{children}</div>
      <div data-testid="yolo-panel-scroll-content" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div role="tabpanel" aria-label="标注数据集" className="flex min-w-0 flex-col">
          <AnnotationClasses
            defaultExpandAll
            compactChildren
            current={props.markLabel}
            fallbackLabel={marks[0]?.label ?? ''}
            classes={classes}
            onChange={props.setMarkLabel}
            onSelectCategory={props.onClearMarkSelection}
            // 「标注」页签只管标注框：同名样本属于「样本」页签，删类别不能把它们一起删掉。
            categoryHasContent={(name) =>
              marks.some((mark) => mark.sample === false && mark.label.trim() === name)
            }
            categoryCount={(name) => frameMarks.filter((mark) => mark.label.trim() === name).length}
            categoryEnabled={(name) => frameMarks.some((mark) => mark.label.trim() === name && mark.enabled)}
            onToggleCategory={(name) => {
              const members = frameMarks.filter((mark) => mark.label.trim() === name);
              const enabled = members.some((mark) => mark.enabled);
              for (const mark of members) if (mark.enabled === enabled) toggleMark(mark.id);
            }}
            onRenameCategory={(from, to) => { for (const mark of marks) if (mark.label.trim() === from) setMarkClass(mark.id, to); }}
            onDeleteCategory={(name) => {
              // 只删这一类别的标注框；同名样本（sample=true）保留在「样本」页签。
              for (const mark of marks) {
                if (mark.sample === false && mark.label.trim() === name) removeMark(mark.id);
              }
              if (props.markLabel.trim() === name) props.setMarkLabel('');
            }}
            renderCategoryContent={(name) => <DatasetAnnotationList nested
              marks={frameMarks.filter((mark) => mark.label.trim() === name)} frameMarks={frameMarks}
              classes={classes}
              selectedMarkId={selectedMarkId} onJumpToMark={onJumpToMark}
              toggleMark={toggleMark} removeMark={removeMark} setMarkClass={setMarkClass} />}
          />
        </div>
      </div>
      <div className="shrink-0 border-t border-line px-3 py-2">
        <button
          type="button"
          data-testid="yolo-train-start"
          disabled={running || count === 0}
          onClick={onStartTraining}
          title={running ? '先停止检测' : count === 0 ? '先添加标注' : '在 AI 工作台用这些标注训练模型'}
          className="flex h-7 w-full items-center justify-center gap-1.5 rounded-sm bg-brand text-badge font-medium text-[#0b0d12] enabled:hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <BrainCircuit className="size-3.5" strokeWidth={1.75} />
          开始训练
        </button>
        {saveActions}
      </div>
    </>
  );
}
