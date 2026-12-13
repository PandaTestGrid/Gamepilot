/**
 * 顶部条「窗口」菜单（对应 UE 的 Window 菜单）：
 *
 *   - 面板显隐（画面栏 / 素材区 / 模块 / 资产 / 工作区 / 控制台 / 调试抽屉）——勾选式；
 *   - 日志：在底栏事件流 / 日志 / 控制台 / 运行记录之间切换（对应 UE 的日志分组）；
 *   - 布局：均衡 / 画面优先 / 状态图优先 / 调试优先、恢复默认，以及加载/保存/移除自定义布局；
 *   - 启用全屏（F11）。
 *
 * 比例来自各 Group 的 `onLayoutChanged` 快照（layout-specs.snapshotLayouts），
 * 显隐来自 ui.store；自定义布局存 localStorage（layout/custom-layouts.ts）。
 */
import { Check, ChevronRight, LayoutDashboard, Maximize, Trash2 } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { DEBUG_DOCK_TABS } from '@/features/debug/tabs';
import {
  defaultLayoutName,
  loadSavedLayouts,
  removeSavedLayout,
  saveSavedLayout,
  type SavedLayouts,
} from '@/layout/shell/custom-layouts';
import { applyLayoutView, currentLayoutView, DEFAULT_LAYOUT_VIEW } from '@/layout/shell/layout-view';
import {
  applyLayoutPreset,
  applyLayoutSnapshot,
  LAYOUT_PRESETS,
  resetLayouts,
  snapshotLayouts,
} from '@/layout/shell/layout-specs';
import { useDismissOnOutside } from '@/lib/hooks/use-dismiss-on-outside';
import { cn } from '@/lib/utils';
import { devLog } from '@/lib/rpc';
import { useUiStore } from '@/stores/ui.store';

export function MenuSection({ children }: { readonly children: ReactNode }): ReactNode {
  return <div className="px-3 pt-1.5 pb-0.5 text-[10px] tracking-wide text-faint">{children}</div>;
}

export function MenuDivider(): ReactNode {
  return <div className="my-1 h-px bg-line" />;
}

export function MenuItem({
  children,
  onClick,
  checked,
  shortcut,
  hint,
  testId,
}: {
  readonly children: ReactNode;
  readonly onClick: () => void;
  /** 传给 undefined 时按普通菜单项渲染（布局预设）；true/false 时是勾选项 */
  readonly checked?: boolean;
  readonly shortcut?: string;
  readonly hint?: string;
  readonly testId?: string;
}): ReactNode {
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={checked}
      data-testid={testId}
      title={hint}
      onClick={onClick}
      className="flex h-6 w-full items-center gap-1.5 px-2 text-left text-badge text-dim hover:bg-raised hover:text-fg focus-visible:bg-raised focus-visible:outline-none"
    >
      <span className="flex size-3.5 shrink-0 items-center justify-center text-brand">
        {checked ? <Check className="size-3" strokeWidth={2.25} /> : null}
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut ? <span className="shrink-0 text-[10px] text-faint">{shortcut}</span> : null}
    </button>
  );
}

export function WindowMenu({
  align = 'right',
  compact = false,
}: {
  /** 菜单条里用 left（贴着按钮左边展开）；顶部工具条里的独立按钮用 right */
  readonly align?: 'left' | 'right';
  /** macOS 系统菜单栏接管文字菜单后，窗口里只留一个「面板与布局」图标入口 */
  readonly compact?: boolean;
} = {}): ReactNode {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left?: number; right?: number }>({
    top: 0,
    right: 0,
  });
  const [saving, setSaving] = useState(false);
  const [layoutName, setLayoutName] = useState('');
  const [saved, setSaved] = useState<SavedLayouts>({});
  const [fullscreen, setFullscreen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const leftPaneOpen = useUiStore((state) => state.leftPaneOpen);
  const rightPaneOpen = useUiStore((state) => state.rightPaneOpen);
  const materialOpen = useUiStore((state) => state.materialOpen);
  const dockOpen = useUiStore((state) => state.dockOpen);
  const dockTab = useUiStore((state) => state.dockTab);

  const toggleLeftPane = useUiStore((state) => state.toggleLeftPane);
  const toggleRightPane = useUiStore((state) => state.toggleRightPane);
  const setMaterialOpen = useUiStore((state) => state.setMaterialOpen);
  const toggleDock = useUiStore((state) => state.toggleDock);

  useDismissOnOutside(open, () => setOpen(false), [buttonRef, menuRef], {
    onResize: true,
    restoreFocus: () => buttonRef.current?.focus(),
  });

  const openMenu = (): void => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) {
      setPosition(
        align === 'left'
          ? { top: rect.bottom + 2, left: Math.max(8, rect.left) }
          : { top: rect.bottom + 4, right: Math.max(8, window.innerWidth - rect.right) },
      );
    }
    setSaving(false);
    setLayoutName(defaultLayoutName(Object.keys(loadSavedLayouts())));
    setSaved(loadSavedLayouts());
    setOpen(true);
  };

  /* ------------------------------------------------------------ 全屏 */
  useEffect(() => {
    let active = true;
    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => getCurrentWindow().isFullscreen())
      .then((value) => {
        if (active) {
          setFullscreen(Boolean(value));
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const toggleFullscreen = useCallback((): void => {
    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => getCurrentWindow().setFullscreen(!fullscreen))
      .then(() => setFullscreen((value) => !value))
      .catch((error: unknown) => {
        devLog(`切换全屏失败: ${error instanceof Error ? error.message : String(error)}`);
      });
  }, [fullscreen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'F11') {
        return;
      }
      event.preventDefault();
      toggleFullscreen();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleFullscreen]);

  /* ------------------------------------------------------------ 布局 */
  const loadLayout = (name: string): void => {
    const layout = saved[name];
    if (!layout) {
      return;
    }
    applyLayoutSnapshot(layout.sizes);
    applyLayoutView(layout.view);
    requestAnimationFrame(() => {
      if (layout.homeDock)
        window.dispatchEvent(new CustomEvent('gamepilot:restore-home-layout', { detail: layout.homeDock }));
      else window.dispatchEvent(new Event('gamepilot:reset-home-layout'));
    });
    setOpen(false);
  };

  const saveLayout = (): void => {
    const ok = saveSavedLayout(layoutName, { sizes: snapshotLayouts(), view: currentLayoutView() });
    if (!ok) {
      return;
    }
    const next = loadSavedLayouts();
    setSaved(next);
    setSaving(false);
    setLayoutName(defaultLayoutName(Object.keys(next)));
  };

  const removeLayout = (name: string): void => {
    if (!removeSavedLayout(name)) {
      return;
    }
    const next = loadSavedLayouts();
    setSaved(next);
    setLayoutName(defaultLayoutName(Object.keys(next)));
  };

  return (
    <div className="shrink-0">
      <button
        ref={buttonRef}
        type="button"
        data-testid="window-menu-button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={openMenu}
        aria-label={compact ? '面板与布局' : undefined}
        title={compact ? '面板 / 日志 / 布局 / 全屏' : '窗口：面板显隐 / 布局 / 全屏'}
        className={cn(
          compact
            ? 'flex size-7 items-center justify-center rounded-sm'
            : 'flex h-full items-center gap-1 rounded-sm px-2.5 text-badge whitespace-nowrap',
          open ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg',
        )}
      >
        {compact ? <LayoutDashboard className="size-4" /> : '窗口'}
      </button>
      {open ? (
        <div
          ref={menuRef}
          role="menu"
          data-testid="window-menu"
          aria-label="窗口"
          style={{
            position: 'fixed',
            top: position.top,
            left: position.left,
            right: position.right,
          }}
          className="z-50 max-h-[calc(100vh-3rem)] w-60 overflow-y-auto rounded-sm border border-line bg-panel py-1 text-body shadow-none"
        >
          <MenuSection>面板</MenuSection>
          <MenuItem checked={leftPaneOpen} onClick={toggleLeftPane}>
            画面栏（投屏 + 内容浏览器）
          </MenuItem>
          <MenuItem
            checked={leftPaneOpen && materialOpen}
            onClick={() => {
              if (!leftPaneOpen) {
                toggleLeftPane();
              }
              setMaterialOpen(!materialOpen);
            }}
          >
            内容浏览器（项目 + 素材 · 投屏下面）
          </MenuItem>
          <MenuItem checked={rightPaneOpen} onClick={toggleRightPane}>
            工作区（右栏）
          </MenuItem>
          <MenuItem checked={dockOpen && dockTab === 'console'} onClick={() => toggleDock('console')}>
            控制台（底部抽屉）
          </MenuItem>
          <MenuItem checked={dockOpen} onClick={() => toggleDock(dockTab)}>
            调试抽屉
          </MenuItem>

          <MenuDivider />
          <MenuSection>日志</MenuSection>
          {DEBUG_DOCK_TABS.map((tab) => (
            <MenuItem
              key={tab.id}
              checked={dockOpen && dockTab === tab.id}
              onClick={() => {
                useUiStore.setState({ dockTab: tab.id, dockOpen: true });
              }}
            >
              {tab.label}
            </MenuItem>
          ))}

          <MenuDivider />
          <MenuSection>布局</MenuSection>
          {LAYOUT_PRESETS.map((preset) => (
            <MenuItem
              key={preset.id}
              onClick={() => {
                applyLayoutPreset(preset);
                setOpen(false);
              }}
              hint={preset.note}
            >
              {preset.name}
            </MenuItem>
          ))}
          <MenuItem
            onClick={() => {
              resetLayouts();
              applyLayoutView(DEFAULT_LAYOUT_VIEW);
              setOpen(false);
            }}
          >
            恢复默认布局
          </MenuItem>

          <MenuDivider />
          {saving ? (
            <div className="px-2 py-1">
              <input
                autoFocus
                value={layoutName}
                data-testid="window-menu-layout-name"
                onChange={(event) => setLayoutName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    saveLayout();
                  } else if (event.key === 'Escape') {
                    event.stopPropagation();
                    setSaving(false);
                  }
                }}
                placeholder="布局名"
                className="h-6 w-full rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg placeholder:text-faint focus:border-brand focus:outline-none"
              />
              <div className="mt-1 flex justify-end gap-1">
                <button
                  type="button"
                  data-testid="window-menu-save-confirm"
                  onClick={saveLayout}
                  className="rounded-sm border border-brand/60 px-1.5 text-badge text-brand hover:bg-raised"
                >
                  保存
                </button>
                <button
                  type="button"
                  onClick={() => setSaving(false)}
                  className="rounded-sm border border-line px-1.5 text-badge text-dim hover:bg-raised hover:text-fg"
                >
                  取消
                </button>
              </div>
            </div>
          ) : (
            <MenuItem
              onClick={() => {
                setSaving(true);
                setLayoutName(defaultLayoutName(Object.keys(saved)));
              }}
              testId="window-menu-save-layout"
            >
              保存布局…
            </MenuItem>
          )}

          {Object.keys(saved).length > 0 ? (
            <div className="px-2 pt-1 pb-0.5 text-[10px] text-faint">已保存的布局</div>
          ) : null}
          {Object.keys(saved).map((name) => (
            <div key={name} className="group flex items-center">
              <button
                type="button"
                onClick={() => loadLayout(name)}
                title={`加载布局：${name}`}
                className="flex h-6 min-w-0 flex-1 items-center gap-1.5 px-2 text-left text-badge text-dim hover:bg-raised hover:text-fg"
              >
                <ChevronRight className="size-3 shrink-0 text-faint" />
                <span className="min-w-0 flex-1 truncate">{name}</span>
              </button>
              <button
                type="button"
                title={`移除布局：${name}`}
                aria-label={`移除布局 ${name}`}
                onClick={() => removeLayout(name)}
                className="mr-1 flex size-5 shrink-0 items-center justify-center rounded-sm text-faint opacity-0 group-hover:opacity-100 hover:bg-raised hover:text-failed"
              >
                <Trash2 className="size-3" />
              </button>
            </div>
          ))}

          <MenuDivider />
          <MenuItem onClick={toggleFullscreen} shortcut="F11" testId="window-menu-fullscreen">
            <span className="inline-flex items-center gap-1">
              <Maximize className="size-3" />
              {fullscreen ? '退出全屏' : '启用全屏'}
            </span>
          </MenuItem>
        </div>
      ) : null}
    </div>
  );
}
