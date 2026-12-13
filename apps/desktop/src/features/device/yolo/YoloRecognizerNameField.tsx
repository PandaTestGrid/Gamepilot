import type { ReactNode } from 'react';
import { Input } from '@/ui/controls';

import type { YoloDialogModel } from '@/features/device/yolo/dialog/use-yolo-dialog';

/** 识别器名称就放在标题栏（一个名字只出现一次，不再在右栏底部重复一套表单）。 */
export function YoloRecognizerNameField({ dialog }: { readonly dialog: YoloDialogModel }): ReactNode {
  const { label, setLabelOverride, setMarks, isEditMode } = dialog;
  return (
    <Input
      data-testid="yolo-label"
      aria-label="识别器名称"
      value={label}
      title={isEditMode ? '改名会一起更新引用它的模块' : undefined}
      placeholder="识别器名称"
      onChange={(event) => {
        const next = event.target.value;
        const previous = label;
        setLabelOverride(next);
        // 只改仍等于旧识别器名的框：用户单独设过的类别（同图多类）不能被洗掉
        setMarks((current) =>
          current.map((item) => (item.label === previous ? { ...item, label: next } : item)),
        );
      }}
      className="w-40 shrink"
    />
  );
}
