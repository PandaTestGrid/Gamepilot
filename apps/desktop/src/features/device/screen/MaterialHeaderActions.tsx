import { Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';

import { RecordTools } from '@/features/device/record/RecordTools';
import { openAiRecognizerEditor } from '@/lib/window/open-ai-editor';
import { cn } from '@/lib/utils';
import { useDeviceStore } from '@/stores/device.store';
import { useUiStore } from '@/stores/ui.store';

/** 素材内容头部右侧的 AI 识别入口 + 录制工具（和素材区一起折叠，不占停靠面板标题行）。 */
export function MaterialHeaderActions({ deviceId }: { deviceId?: string }): ReactNode {
  const activeId = useDeviceStore((state) => state.activeId);
  const id = deviceId ?? activeId ?? '';
  const deviceConnected = useDeviceStore(
    (state) => state.devices.find((device) => device.id === id)?.status === 'connected',
  );
  const aiEditor = useUiStore((state) => state.aiEditor);
  const aiEditorOpenHere = Boolean(aiEditor && aiEditor.deviceId === id);
  return (
    <div className="flex shrink-0 items-center gap-1" data-testid="material-header-actions">
      <button
        type="button"
        data-testid="material-ai-recognizer"
        aria-label="AI 识别"
        aria-pressed={aiEditorOpenHere}
        disabled={!deviceConnected}
        title={
          !deviceConnected
            ? '先连接设备再新建 AI 识别器'
            : aiEditorOpenHere
              ? '中间编辑器正在新建 AI 识别器：框一个示例，找同类目标'
              : '在中间编辑器新建 AI 识别器：框一个示例，找同类目标'
        }
        onClick={() => openAiRecognizerEditor(id, null)}
        className={cn(
          'flex size-5 shrink-0 items-center justify-center rounded-sm',
          aiEditorOpenHere ? 'bg-brand/20 text-brand' : 'text-dim hover:bg-raised hover:text-fg',
          !deviceConnected && 'cursor-not-allowed opacity-40 hover:bg-transparent hover:text-dim',
        )}
      >
        <Sparkles className="size-3.5" strokeWidth={1.75} />
      </button>
      <RecordTools deviceId={id} />
    </div>
  );
}
