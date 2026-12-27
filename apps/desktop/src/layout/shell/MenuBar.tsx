/**
 * 自绘标题栏（VS Code / UE 那类顶部菜单行）：
 *
 *   [logo] 文件 编辑 运行 窗口 工具 帮助  ……（居中：当前文档名）…… [快捷图标] [— □ ✕]
 *
 * Windows 上原生标题栏已经关掉，这一行同时承担"标题栏 + 菜单栏"的职责；
 * macOS 保留系统红绿灯（原生标题栏做成透明 Overlay），文字菜单改由屏幕顶部的
 * 系统菜单栏提供（src-tauri/src/menu.rs），这里只剩 logo、文档名、面板开关和图标：
 *   - 文件：打开资产面板、退出应用
 *   - 编辑：撤销 / 重做（流程画布）
 *   - 运行：运行 / 停止当前工作流
 *   - 窗口：面板显隐 / 日志 / 布局 / 全屏（复用 `WindowMenu`）
 *   - 工具：引擎自检 / 重启引擎 / 恢复默认布局
 *   - 帮助：关于（版本与运行信息）
 *
 * 高度 36px（比普通菜单栏高一点，和 VS Code 的标题栏接近）；下面直接是工作区，设备标签并进画面面板头。
 */
import {
  CircleHelp,
  Gamepad2,
  MessageSquare,
  Minus,
  PlugZap,
  RefreshCw,
  RotateCcw,
  Settings as SettingsIcon,
  Square,
  X,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { applyLayoutView, DEFAULT_LAYOUT_VIEW } from '@/layout/shell/layout-view';
import { resetLayouts } from '@/layout/shell/layout-specs';
import { MenuDivider, MenuItem, WindowMenu } from '@/layout/shell/WindowMenu';
import { PaneToggles } from '@/layout/shell/PaneToggles';
import { useDismissOnOutside } from '@/lib/hooks/use-dismiss-on-outside';
import { useRunControl } from '@/lib/hooks/useRunControl';
import { isMacOS } from '@/lib/platform';
import { devLog } from '@/lib/rpc';
import { taskName } from '@/lib/workflow/task-name';
import { useDeviceStore } from '@/stores/device.store';
import { useEngineStore } from '@/stores/engine.store';
import { useGraphStore } from '@/stores/graph.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';
import { cn } from '@/lib/utils';
import { useExtensionManager } from '@/features/extensions/extension-manager.store';

const APP_VERSION = '0.1.0';

function MenuDropdown({
  id,
  label,
  open,
  onOpenChange,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: ReactNode;
}): ReactNode {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ top: 0, left: 0 });

  useDismissOnOutside(open, () => onOpenChange(false), [buttonRef, panelRef], {
    onResize: true,
    restoreFocus: () => buttonRef.current?.focus(),
  });

  return (
    <div className="flex items-stretch">
      <button
        ref={buttonRef}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={`menu-${id}-button`}
        onClick={() => {
          if (!open) {
            const rect = buttonRef.current?.getBoundingClientRect();
            if (rect) {
              setPosition({ top: rect.bottom + 2, left: Math.max(8, rect.left) });
            }
          }
          onOpenChange(!open);
        }}
        className={cn(
          'flex h-full items-center px-2 text-badge',
          open ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg',
        )}
      >
        {label}
      </button>
      {open ? (
        <div
          ref={panelRef}
          role="menu"
          data-testid={`menu-${id}`}
          aria-label={label}
          style={{ position: 'fixed', top: position.top, left: position.left }}
          className="z-50 min-w-[11.5rem] rounded-sm border border-line bg-panel py-1 text-body shadow-none"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

function AboutDialog({ onClose }: { readonly onClose: () => void }): ReactNode {
  return (
    <div
      data-testid="about-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="关于 GamePilot"
      onClick={onClose}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="w-80 rounded-sm border border-line bg-panel p-4 text-body"
      >
        <div className="mb-2 flex items-center">
          <span className="font-medium text-fg">GamePilot</span>
          <span className="ml-2 text-badge text-faint">v{APP_VERSION}</span>
          <button
            type="button"
            aria-label="关闭"
            data-testid="about-close"
            onClick={onClose}
            className="ml-auto flex size-6 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
          >
            <X className="size-3.5" />
          </button>
        </div>
        <p className="text-badge leading-relaxed text-dim">
          面向游戏的状态机式自动化工作台。识别、执行都在本机完成，画面不上传。
        </p>
        <p className="mt-2 text-[10px] text-faint">Tauri 2 · React · Python 引擎</p>
      </div>
    </div>
  );
}

function WindowControls(): ReactNode {
  const run = (action: 'minimize' | 'maximize' | 'close'): void => {
    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => {
        const window = getCurrentWindow();
        if (action === 'minimize') {
          return window.minimize();
        }
        if (action === 'maximize') {
          return window.toggleMaximize();
        }
        return window.close();
      })
      .catch((error: unknown) => {
        devLog(`窗口操作(${action})失败: ${error instanceof Error ? error.message : String(error)}`);
      });
  };
  return (
    <div className="flex shrink-0 items-stretch">
      <button
        type="button"
        aria-label="最小化"
        onClick={() => run('minimize')}
        className="flex w-11 items-center justify-center text-dim hover:bg-raised hover:text-fg"
      >
        <Minus className="size-4" />
      </button>
      <button
        type="button"
        aria-label="最大化"
        onClick={() => run('maximize')}
        className="flex w-11 items-center justify-center text-dim hover:bg-raised hover:text-fg"
      >
        <Square className="size-3.5" />
      </button>
      <button
        type="button"
        aria-label="关闭"
        onClick={() => run('close')}
        className="flex w-11 items-center justify-center text-dim hover:bg-[#c42b1c] hover:text-white"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}

/** 标题栏右侧的快捷图标（参考 VS Code 标题栏右端的 +/侧栏/设置那组）。 */
function QuickAction({
  label,
  title,
  onClick,
  active,
  children,
}: {
  readonly label: string;
  readonly title: string;
  readonly onClick: () => void;
  readonly active?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <button
      type="button"
      aria-label={label}
      title={title}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'flex size-7 items-center justify-center rounded-sm',
        active ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg',
      )}
    >
      {children}
    </button>
  );
}

export function MenuBar(): ReactNode {
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  /** macOS 全屏时系统会藏起红绿灯，左上角给红绿灯的空位要跟着收掉 */
  const [macFullscreen, setMacFullscreen] = useState(false);
  const selfCheck = useEngineStore((state) => state.selfCheck);
  const restart = useEngineStore((state) => state.restart);
  const current = useSessionStore((state) => state.currentWorkflow);
  const aiEditor = useUiStore((state) => state.aiEditor);
  const aiEditorActive = useUiStore((state) => state.aiEditorActive);
  const chatOpen = useUiStore((state) => state.chatOpen);
  const settingsOpen = useUiStore((state) => state.settingsOpen);
  const activeId = useDeviceStore((state) => state.activeId);
  const run = useRunControl();
  const undoFlow = useGraphStore((state) => state.undoFlow);
  const redoFlow = useGraphStore((state) => state.redoFlow);
  /** macOS 的窗口按钮是系统红绿灯（原生标题栏 + Overlay），不再由前端画。 */
  const macOS = isMacOS();

  // 标题栏居中显示"现在编辑的是哪份文档"（参考 VS Code 标题栏中间的项目名）
  const root = current?.root ?? '';
  const aiHere = aiEditor !== null && aiEditor.deviceId === activeId;
  const aiDocumentActive = aiHere && aiEditorActive;
  const docName = aiDocumentActive
    ? `AI 识别 · ${aiEditor.label ?? '新建'}`
    : root
      ? taskName(root)
      : 'GamePilot';

  const closeMenus = (): void => setOpenMenu(null);

  /* ------------------------------------------------ 菜单动作（两平台共用） */
  // Windows 由窗口内菜单直接调用；macOS 由系统菜单栏的 `app-menu` 事件调用，
  // 事件 id 见 src-tauri/src/menu.rs，两边要一起改。
  const openAssets = (): void => {
    useExtensionManager.getState().hide();
    useUiStore.setState({ rightPaneOpen: true });
  };
  const quitApp = (): void => {
    void import('@tauri-apps/plugin-process')
      .then(({ exit }) => exit(0))
      .catch((error: unknown) => {
        devLog(`退出应用失败: ${error instanceof Error ? error.message : String(error)}`);
      });
  };
  const resetDefaultLayout = (): void => {
    resetLayouts();
    applyLayoutView(DEFAULT_LAYOUT_VIEW);
  };

  // 用 ref 装最新的处理器，系统菜单监听只注册一次。
  // ref 只能在渲染外写：每次提交后同步一次，菜单事件用到的始终是当帧的状态。
  const nativeMenuRef = useRef<(id: string) => void>(() => undefined);
  useEffect(() => {
    nativeMenuRef.current = (id: string) => {
      switch (id) {
        case 'file.assets':
          openAssets();
          break;
        case 'edit.undo':
          void undoFlow();
          break;
        case 'edit.redo':
          void redoFlow();
          break;
        case 'run.toggle':
          run.toggle();
          break;
        case 'tools.selfcheck':
          void selfCheck();
          break;
        case 'tools.restart':
          void restart();
          break;
        case 'tools.reset-layout':
          resetDefaultLayout();
          break;
        case 'help.about':
          setAboutOpen(true);
          break;
        default:
          devLog(`未知的系统菜单命令: ${id}`);
      }
    };
  });

  useEffect(() => {
    if (!macOS) {
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void import('@tauri-apps/api/event')
      .then(({ listen }) => listen<string>('app-menu', (event) => nativeMenuRef.current(event.payload)))
      .then((off) => {
        if (disposed) {
          off();
        } else {
          unlisten = off;
        }
      })
      .catch((error: unknown) => {
        devLog(`监听系统菜单失败: ${error instanceof Error ? error.message : String(error)}`);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [macOS]);

  // macOS 全屏时系统会藏起红绿灯，左上角那 76px 空位要跟着收掉，否则 logo 前面空一截。
  useEffect(() => {
    if (!macOS) {
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void import('@tauri-apps/api/window')
      .then(async ({ getCurrentWindow }) => {
        const win = getCurrentWindow();
        const sync = (): void => {
          void win
            .isFullscreen()
            .then((value) => {
              if (!disposed) {
                setMacFullscreen(Boolean(value));
              }
            })
            .catch(() => undefined);
        };
        sync();
        // 进出全屏（绿点 / 菜单 / F11）都会触发 resize，没有单独的全屏事件。
        const off = await win.onResized(sync);
        if (disposed) {
          off();
        } else {
          unlisten = off;
        }
      })
      .catch((error: unknown) => {
        devLog(`监听全屏状态失败: ${error instanceof Error ? error.message : String(error)}`);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [macOS]);

  return (
    <div
      role="menubar"
      data-testid="menu-bar"
      data-tauri-drag-region
      className="relative flex h-9 shrink-0 items-stretch border-b border-line bg-panel text-badge"
    >
      {/* 自绘标题栏：logo + 菜单 ……居中文档名…… 快捷图标 + 窗口控件（Windows 原生标题栏已关掉） */}
      {/* macOS 的红绿灯浮在左上角，留出它们的宽度；全屏时系统把红绿灯藏起来，这里也不留 */}
      {macOS && !macFullscreen ? (
        <div data-testid="macos-traffic-lights" data-tauri-drag-region className="w-[76px] shrink-0" />
      ) : null}
      <div
        data-tauri-drag-region
        className="flex shrink-0 items-center gap-2 px-2.5 text-dim"
        title="GamePilot"
      >
        <Gamepad2 className="size-4 text-brand" strokeWidth={1.75} />
        <span className="text-body font-medium text-fg">GamePilot</span>
      </div>
      {/* macOS 的菜单在系统顶部菜单栏（src-tauri/src/menu.rs），窗口里不再画文字菜单 */}
      {macOS ? null : (
        <>
          <span className="my-1.5 w-px shrink-0 bg-line" />
          <MenuDropdown
            id="file"
            label="文件"
            open={openMenu === 'file'}
            onOpenChange={(open) => setOpenMenu(open ? 'file' : null)}
          >
            <MenuItem
              testId="menu-file-assets"
              onClick={() => {
                closeMenus();
                openAssets();
              }}
            >
              打开资产面板（工作区 / 工作流）
            </MenuItem>
            <MenuDivider />
            <MenuItem
              testId="menu-file-quit"
              onClick={() => {
                closeMenus();
                quitApp();
              }}
            >
              退出应用
            </MenuItem>
          </MenuDropdown>

          <MenuDropdown
            id="edit"
            label="编辑"
            open={openMenu === 'edit'}
            onOpenChange={(open) => setOpenMenu(open ? 'edit' : null)}
          >
            <MenuItem
              testId="menu-edit-undo"
              shortcut="Ctrl+Z"
              onClick={() => {
                closeMenus();
                void undoFlow();
              }}
            >
              撤销
            </MenuItem>
            <MenuItem
              testId="menu-edit-redo"
              shortcut="Ctrl+Y"
              onClick={() => {
                closeMenus();
                void redoFlow();
              }}
            >
              重做
            </MenuItem>
          </MenuDropdown>

          <MenuDropdown
            id="run"
            label="运行"
            open={openMenu === 'run'}
            onOpenChange={(open) => setOpenMenu(open ? 'run' : null)}
          >
            <MenuItem
              testId="menu-run-toggle"
              shortcut={run.running ? '停止' : 'F5'}
              onClick={() => {
                closeMenus();
                run.toggle();
              }}
            >
              {run.blocker ? `运行（${run.blocker}）` : run.running ? '停止' : '运行当前工作流'}
            </MenuItem>
          </MenuDropdown>

          <WindowMenu align="left" />

          <MenuDropdown
            id="tools"
            label="工具"
            open={openMenu === 'tools'}
            onOpenChange={(open) => setOpenMenu(open ? 'tools' : null)}
          >
            <MenuItem
              testId="menu-tools-selfcheck"
              onClick={() => {
                closeMenus();
                void selfCheck();
              }}
            >
              <span className="inline-flex items-center gap-1.5">
                <PlugZap className="size-3" /> 引擎自检
              </span>
            </MenuItem>
            <MenuItem
              testId="menu-tools-restart"
              onClick={() => {
                closeMenus();
                void restart();
              }}
            >
              <span className="inline-flex items-center gap-1.5">
                <RefreshCw className="size-3" /> 重启引擎
              </span>
            </MenuItem>
            <MenuDivider />
            <MenuItem
              testId="menu-tools-reset-layout"
              onClick={() => {
                closeMenus();
                resetDefaultLayout();
              }}
            >
              <span className="inline-flex items-center gap-1.5">
                <RotateCcw className="size-3" /> 恢复默认布局
              </span>
            </MenuItem>
          </MenuDropdown>

          <MenuDropdown
            id="help"
            label="帮助"
            open={openMenu === 'help'}
            onOpenChange={(open) => setOpenMenu(open ? 'help' : null)}
          >
            <MenuItem
              testId="menu-help-about"
              onClick={() => {
                closeMenus();
                setAboutOpen(true);
              }}
            >
              关于 GamePilot
            </MenuItem>
          </MenuDropdown>
        </>
      )}

      <div data-tauri-drag-region className="flex-1" />

      {/* 居中文档名（VS Code 标题栏中间那块的用法） */}
      <span
        data-tauri-drag-region
        title={aiDocumentActive ? 'AI 识别器文档' : root || '还没有打开工作流'}
        className="pointer-events-none absolute left-1/2 top-1/2 max-w-[42vw] -translate-x-1/2 -translate-y-1/2 truncate text-badge text-dim"
      >
        {docName}
      </span>

      <div className="flex shrink-0 items-center gap-1 px-1">
        {/* macOS 没有窗口内文字菜单，布局 / 面板 / 日志收在一个图标里 */}
        {macOS ? <WindowMenu align="right" compact /> : null}
        <PaneToggles />
        <span className="mx-0.5 h-3.5 w-px bg-line" />
        <QuickAction
          label="AI 会话"
          title={chatOpen ? '收起右侧 AI 会话' : '打开右侧 AI 会话'}
          active={chatOpen}
          onClick={() => useUiStore.getState().toggleChat()}
        >
          <MessageSquare className="size-4" />
        </QuickAction>
        <QuickAction
          label="设置"
          title="打开设置（面板 / 布局 / 引擎）"
          active={settingsOpen}
          onClick={() => useUiStore.getState().toggleSettings()}
        >
          <SettingsIcon className="size-4" />
        </QuickAction>
        <QuickAction label="关于" title="关于 GamePilot" onClick={() => setAboutOpen(true)}>
          <CircleHelp className="size-4" />
        </QuickAction>
      </div>

      {/* macOS 用系统红绿灯，右侧不再有 — □ ✕ */}
      {macOS ? null : (
        <>
          <span className="my-1.5 w-px shrink-0 bg-line" />
          <WindowControls />
        </>
      )}

      {aboutOpen ? <AboutDialog onClose={() => setAboutOpen(false)} /> : null}
    </div>
  );
}
