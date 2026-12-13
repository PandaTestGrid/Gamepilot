/**
 * 样本类别树：类别文件夹 + 样本缩略图 + 每类的启用开关。
 * 「样本」页签和本地 YOLOE 的模板区共用这一份接线，避免两处各写一遍。
 */
import type { ReactNode } from 'react';

import { AnnotationClasses } from '@/features/device/annotate/AnnotationClasses';
import { YoloCategorySamples } from '@/features/device/yolo/YoloCategorySamples';
import type { YoloSettingsPanelProps } from '@/features/device/yolo/YoloSettingsPanel';
import { isSampleMark } from '@/features/device/yolo/dialog/types';

export function SampleCategoryTree({
  props,
  listLabel,
}: {
  readonly props: YoloSettingsPanelProps;
  /** 同一页面有多份类别列表时用来区分（默认「标注类别」）。 */
  readonly listLabel?: string;
}): ReactNode {
  const {
    marks,
    markLabel,
    label,
    setMarkLabel,
    onClearMarkSelection,
    refsDirtyRef,
    setMarks,
    selectedMarkId,
    onJumpToMark,
    toggleMark,
    removeMark,
  } = props;
  const samples = marks.filter(isSampleMark);
  const samplesOf = (name: string) => samples.filter((mark) => mark.label.trim() === name);
  const categoryColor = (name: string): string | undefined =>
    samplesOf(name).find((mark) => mark.color)?.color;

  return (
    <AnnotationClasses
      current={markLabel}
      {...(listLabel === undefined ? {} : { listLabel })}
      fallbackLabel={samples[0]?.label.trim() ?? ''}
      classes={samples.map((mark) => mark.label)}
      onChange={setMarkLabel}
      onSelectCategory={() => onClearMarkSelection?.()}
      categoryColor={categoryColor}
      categoryCount={(name) => samplesOf(name).length}
      categoryEnabled={(name) => samplesOf(name).some((mark) => mark.enabled)}
      onToggleCategory={(name) => {
        const next = !samplesOf(name).some((mark) => mark.enabled);
        refsDirtyRef.current = true;
        setMarks((current) =>
          current.map((mark) =>
            isSampleMark(mark) && mark.label.trim() === name ? { ...mark, enabled: next } : mark,
          ),
        );
      }}
      categoryHasContent={(name) => samplesOf(name).length > 0}
      onRenameCategory={(from, to) => {
        const name = to.trim();
        if (!name || name === from) return;
        refsDirtyRef.current = true;
        setMarks((current) =>
          current.map((mark) => (mark.label.trim() === from ? { ...mark, label: name } : mark)),
        );
        if ((markLabel.trim() || label) === from) setMarkLabel(name);
      }}
      onDeleteCategory={(name) => {
        refsDirtyRef.current = true;
        // 只删这一类别的样本；同名标注框属于「标注」页签，不能连带删掉。
        setMarks((current) =>
          current.filter((mark) => !(isSampleMark(mark) && mark.label.trim() === name)),
        );
        if (markLabel.trim() === name) setMarkLabel('');
      }}
      renderCategoryContent={(name) => (
        <YoloCategorySamples
          category={name}
          marks={marks}
          selectedMarkId={selectedMarkId}
          onJumpToMark={onJumpToMark}
          toggleMark={toggleMark}
          removeMark={removeMark}
          setMarks={setMarks}
          refsDirtyRef={refsDirtyRef}
        />
      )}
    />
  );
}
