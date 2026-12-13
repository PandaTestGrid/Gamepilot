import { useRef, useState, type ReactNode } from 'react';
import { useNativeFileDrop } from '@/lib/use-native-file-drop';

/** 扩展管理面板的投放区：拖入 ZIP → 走原有「确认安装」流程。 */
export function ExtensionDropZone({
  onZip,
  onReject,
  children,
}: {
  onZip: (path: string) => void;
  onReject: (reason: string) => void;
  children: ReactNode;
}): ReactNode {
  const target = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  useNativeFileDrop(target, {
    onEnter: () => setDragging(true),
    onLeave: () => setDragging(false),
    onDrop: (paths) => {
      setDragging(false);
      const zip = paths.find((path) => path.toLowerCase().endsWith('.zip'));
      if (zip) onZip(zip);
      else onReject('只支持 ZIP 安装包');
    },
  });
  return (
    <div ref={target} className="relative flex h-full min-h-0 flex-col" data-testid="extension-drop-zone">
      {children}
      {dragging ? (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center border border-dashed border-brand bg-canvas text-brand">
          松开安装扩展
        </div>
      ) : null}
    </div>
  );
}
