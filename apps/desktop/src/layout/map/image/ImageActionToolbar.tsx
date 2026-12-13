import { cn } from '@/lib/utils';
import { VIEWPORT_TOOL_BUTTON } from '@/layout/shell/viewport-tool-style';
import { Undo2, Redo2, RotateCw, FlipHorizontal2, FlipVertical2, Crop, ScanText, RotateCcw, Download } from 'lucide-react';
export type ImageAction = 'undo' | 'redo' | 'reset' | 'rotate' | 'flipX' | 'flipY' | 'crop' | 'ocr' | 'export';
export const IMAGE_ICON_BUTTON = 'flex size-6 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg disabled:opacity-35 focus-visible:outline-1 focus-visible:outline-brand';
const ACTIONS = [['undo','撤销',Undo2],['redo','重做',Redo2],['reset','重置图片',RotateCcw],['rotate','旋转90°',RotateCw],['flipX','水平翻转',FlipVertical2],['flipY','垂直翻转',FlipHorizontal2],['crop','裁剪',Crop],['ocr','OCR',ScanText],['export','下载',Download]] as const;
export function ImageActionToolbar({ onAction, disabled = false, canUndo = false, canRedo = false, floating = false }: { readonly onAction: (action: ImageAction) => void; readonly disabled?: boolean; readonly canUndo?: boolean; readonly canRedo?: boolean; readonly floating?: boolean }) {
 return <div data-testid="editor-topbar" role="group" aria-label="图片操作" className={cn(floating ? 'flex flex-wrap items-center gap-0.5' : 'flex h-8 shrink-0 items-center gap-0.5 border-b border-line bg-panel px-2')}>{ACTIONS.map(([action,label,Icon]) => <button type="button" key={action} title={label} aria-label={label} disabled={disabled || (action === 'undo' && !canUndo) || (action === 'redo' && !canRedo)} className={floating ? VIEWPORT_TOOL_BUTTON : IMAGE_ICON_BUTTON} onClick={() => onAction(action)}><Icon className="size-3.5" /></button>)}</div>;
}
