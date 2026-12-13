/**
 * 中间栏的「AI 识别器文档」内容区。
 *
 * 文档标签（工作流 / AI 识别）放在中间栏自己的面板头里（`GraphTabs`），
 * 和设备标签分开，不并到顶部工具栏那一行。
 *
 * `active=false` = 文档还开着、但用户切到了工作流标签：外壳保持挂载（编辑器内的
 * 未保存现场不能丢），只是不再路由标签条/动作按钮，避免和工作流那份重复。
 */
import { AppWindow } from 'lucide-react';
import { type ReactNode } from 'react';

import { YoloRecognizerPane } from '@/features/device/yolo/YoloRecognizerPane';
import { GraphTabs } from '@/features/graph/GraphTabs';
import { openPaneWindow } from '@/lib/window/windows';
import { IconGhostButton, PanelShell } from '@/layout/shell/PanelShell';

export function AiDocumentPane({
  deviceId,
  label,
  active = true,
}: {
  readonly deviceId: string;
  readonly label: string | null;
  readonly active?: boolean;
}): ReactNode {
  return (
    <PanelShell
      title="AI 识别"
      tabs={active ? <GraphTabs /> : undefined}
      actions={
        active ? (
          <IconGhostButton
            label="在独立窗口打开 AI 识别"
            title="在独立窗口中打开（和画面一样，可以拖到另一块屏）"
            onClick={() => void openPaneWindow('ai', deviceId, label ?? undefined)}
          >
            <AppWindow className="size-3.5" />
          </IconGhostButton>
        ) : undefined
      }
    >
      <YoloRecognizerPane deviceId={deviceId} label={label} />
    </PanelShell>
  );
}
