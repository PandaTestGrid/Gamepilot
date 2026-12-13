/**
 * 设置弹窗（Cursor Settings 那种：左边分类、右边内容）。
 *
 * 标题栏的齿轮按钮打开；只放"真的有用"的项：
 *   - 通用：面板显隐（左/右/控制台/内容浏览器）
 *   - 布局：一键预设 + 恢复默认（比例会被记住）
 *   - 引擎：当前状态 + 自检 / 重启（原来顶部条上的引擎入口搬到这里）
 *   - 关于：版本与技术栈
 */
import {
  BookOpen,
  Bot,
  Cpu,
  Gamepad2,
  Info,
  Keyboard,
  LayoutGrid,
  ScrollText,
  Settings as SettingsIcon,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { type ReactNode, useEffect } from 'react';

import { ExtensionSettings } from '@/layout/settings/ExtensionSettings';
import { AiModelSettings } from '@/layout/settings/AiModelSettings';
import { YoloeModelSettings } from '@/layout/settings/YoloeModelSettings';
import { ActionModelSettings } from '@/layout/settings/ActionModelSettings';
import { JevModelSettings } from '@/layout/settings/JevModelSettings';
import { GameProfileSettings } from '@/layout/settings/GameProfileSettings';
import { SkillSettings } from '@/layout/settings/SkillSettings';
import { AuditSettings } from '@/layout/settings/AuditSettings';
import { applyLayoutView, DEFAULT_LAYOUT_VIEW } from '@/layout/shell/layout-view';
import { applyLayoutPreset, LAYOUT_PRESETS, resetLayouts } from '@/layout/shell/layout-specs';
import { useEngineStore } from '@/stores/engine.store';
import { useUiStore } from '@/stores/ui.store';
import { cn } from '@/lib/utils';

type SettingsTab = 'extensions' | 'general' | 'layout' | 'yoloe' | 'models' | 'action' | 'jev' | 'profiles' | 'skills' | 'audit' | 'engine' | 'about';

const TABS: ReadonlyArray<{ id: SettingsTab; label: string; icon: ReactNode }> = [
  { id: 'general', label: '通用', icon: <SlidersHorizontal className="size-3.5" strokeWidth={1.75} /> },
  { id: 'layout', label: '布局', icon: <LayoutGrid className="size-3.5" strokeWidth={1.75} /> },
  { id: 'models', label: 'AI 模型', icon: <Bot className="size-3.5" strokeWidth={1.75} /> },
  { id: 'extensions', label: '扩展', icon: <Cpu className="size-3.5" strokeWidth={1.75} /> },
  { id: 'yoloe', label: '本地 YOLOE', icon: <Cpu className="size-3.5" strokeWidth={1.75} /> },
  { id: 'action', label: '操作模型', icon: <Keyboard className="size-3.5" strokeWidth={1.75} /> },
  { id: 'jev', label: 'AI 自动', icon: <Sparkles className="size-3.5" strokeWidth={1.75} /> },
  { id: 'profiles', label: '游戏档案', icon: <Gamepad2 className="size-3.5" strokeWidth={1.75} /> },
  { id: 'skills', label: 'Skills', icon: <BookOpen className="size-3.5" strokeWidth={1.75} /> },
  { id: 'audit', label: '工具审计', icon: <ScrollText className="size-3.5" strokeWidth={1.75} /> },
  { id: 'engine', label: '引擎', icon: <Cpu className="size-3.5" strokeWidth={1.75} /> },
  { id: 'about', label: '关于', icon: <Info className="size-3.5" strokeWidth={1.75} /> },
];

function ToggleRow({
  label,
  hint,
  checked,
  onChange,
}: {
  readonly label: string;
  readonly hint: string;
  readonly checked: boolean;
  readonly onChange: () => void;
}): ReactNode {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-3 rounded-sm border border-line/70 px-2 py-1.5 hover:border-line">
      <span className="min-w-0">
        <span className="block text-badge text-fg">{label}</span>
        <span className="mt-0.5 block text-[10px] leading-snug text-faint">{hint}</span>
      </span>
      <input
        type="checkbox"
        checked={checked}
        onChange={onChange}
        className="mt-0.5 size-3.5 shrink-0 accent-[var(--brand,#4c8dff)]"
      />
    </label>
  );
}

export function SettingsDialog(): ReactNode {
  const open = useUiStore((state) => state.settingsOpen);
  const toggleSettings = useUiStore((state) => state.toggleSettings);
  const leftPaneOpen = useUiStore((state) => state.leftPaneOpen);
  const rightPaneOpen = useUiStore((state) => state.rightPaneOpen);
  const dockOpen = useUiStore((state) => state.dockOpen);
  const dockTab = useUiStore((state) => state.dockTab);
  const materialOpen = useUiStore((state) => state.materialOpen);
  const toggleLeftPane = useUiStore((state) => state.toggleLeftPane);
  const toggleRightPane = useUiStore((state) => state.toggleRightPane);
  const toggleDock = useUiStore((state) => state.toggleDock);
  const setMaterialOpen = useUiStore((state) => state.setMaterialOpen);
  const engineStatus = useEngineStore((state) => state.status);
  const engineInfo = useEngineStore((state) => state.info);
  const missingMethods = useEngineStore((state) => state.missingMethods);
  const selfCheck = useEngineStore((state) => state.selfCheck);
  const restartEngine = useEngineStore((state) => state.restart);
  const settingsTab = useUiStore((state) => state.settingsTab);
  const setSettingsTab = useUiStore((state) => state.setSettingsTab);
  const tab = settingsTab as SettingsTab;

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        toggleSettings();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, toggleSettings]);

  if (!open) {
    return null;
  }

  const activeTab = TABS.find((item) => item.id === tab) ?? TABS[0];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          toggleSettings();
        }
      }}
    >
      <div
        data-testid="settings-dialog"
        className="flex h-[min(560px,90vh)] w-[min(780px,94vw)] overflow-hidden rounded-md border border-line bg-panel shadow-2xl"
      >
        <aside className="flex w-44 shrink-0 flex-col border-r border-line bg-canvas/40 p-2">
          <div className="mb-2 flex items-center gap-1.5 px-1.5 text-badge font-medium text-fg">
            <SettingsIcon className="size-3.5" strokeWidth={1.75} />
            设置
          </div>
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSettingsTab(item.id)}
              className={cn(
                'flex items-center gap-1.5 rounded-sm px-1.5 py-1 text-left text-badge',
                tab === item.id ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg',
              )}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
          <div className="flex-1" />
          <span className="px-1.5 text-[10px] text-faint">GamePilot 0.1.0</span>
        </aside>

        <section className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-9 shrink-0 items-center border-b border-line px-3">
            <span className="text-panelhead font-medium">{activeTab?.label}</span>
            <div className="flex-1" />
            <button
              type="button"
              aria-label="关闭设置"
              title="关闭设置（Esc）"
              onClick={toggleSettings}
              className="flex size-6 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
            >
              <X className="size-3.5" />
            </button>
          </header>

          <div className="min-h-0 flex-1 space-y-2 overflow-auto p-3 text-badge">
            {tab === 'general' ? (
              <>
                <p className="pb-1 text-[10px] text-faint">面板显隐（和标题栏右侧那三枚开关同步）</p>
                <ToggleRow
                  label="左侧栏"
                  hint="画面 + 内容浏览器（项目树 / 素材网格）"
                  checked={leftPaneOpen}
                  onChange={toggleLeftPane}
                />
                <ToggleRow
                  label="右侧栏"
                  hint="工作区：项目树 / 工作流列表"
                  checked={rightPaneOpen}
                  onChange={toggleRightPane}
                />
                <ToggleRow
                  label="控制台（中栏）"
                  hint="画布下方的工作流运行日志"
                  checked={dockOpen && dockTab === 'console'}
                  onChange={() => toggleDock('console')}
                />
                <ToggleRow
                  label="内容浏览器"
                  hint="投屏下面那一格（项目 + 素材）"
                  checked={materialOpen}
                  onChange={() => setMaterialOpen(!materialOpen)}
                />
              </>
            ) : null}

            {tab === 'models' ? <AiModelSettings /> : null}
            {tab === 'extensions' ? <ExtensionSettings /> : null}

            {tab === 'yoloe' ? <YoloeModelSettings /> : null}

            {tab === 'action' ? <ActionModelSettings /> : null}

            {tab === 'jev' ? <JevModelSettings /> : null}

            {tab === 'profiles' ? <GameProfileSettings /> : null}

            {tab === 'skills' ? <SkillSettings /> : null}

            {tab === 'audit' ? <AuditSettings /> : null}

            {tab === 'layout' ? (
              <>
                <p className="pb-1 text-[10px] text-faint">一键预设（套用后各栏比例会记住）</p>
                <div className="grid grid-cols-2 gap-1.5">
                  {LAYOUT_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      title={preset.note}
                      onClick={() => applyLayoutPreset(preset)}
                      className="rounded-sm border border-line px-2 py-1.5 text-left hover:border-brand/50 hover:bg-raised"
                    >
                      <span className="block text-badge text-fg">{preset.name}</span>
                      <span className="mt-0.5 block text-[10px] leading-snug text-faint">{preset.note}</span>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    resetLayouts();
                    applyLayoutView(DEFAULT_LAYOUT_VIEW);
                  }}
                  className="mt-1 rounded-sm border border-line px-2 py-1 text-badge text-dim hover:border-brand/50 hover:text-fg"
                >
                  恢复默认布局（含面板显隐）
                </button>
              </>
            ) : null}

            {tab === 'engine' ? (
              <>
                <div className="rounded-sm border border-line/70 px-2 py-1.5">
                  <div className="flex items-center gap-2">
                    <span className="text-badge text-fg">
                      {engineStatus === 'ready'
                        ? '引擎已就绪'
                        : engineStatus === 'connecting'
                          ? '引擎启动中…'
                          : engineStatus === 'error'
                            ? '引擎启动失败'
                            : '引擎未连接'}
                    </span>
                    {missingMethods.length > 0 ? (
                      <span className="rounded-sm bg-pending/15 px-1 py-px text-[10px] text-pending">
                        旧进程（缺 {missingMethods.length} 个方法）
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 break-words text-[10px] leading-snug text-faint">{engineInfo}</p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => void selfCheck()}
                    className="rounded-sm border border-line px-2 py-1 text-badge text-dim hover:border-brand/50 hover:text-fg"
                  >
                    引擎自检
                  </button>
                  <button
                    type="button"
                    onClick={() => void restartEngine()}
                    className="rounded-sm border border-line px-2 py-1 text-badge text-dim hover:border-brand/50 hover:text-fg"
                  >
                    重启引擎
                  </button>
                </div>
              </>
            ) : null}

            {tab === 'about' ? (
              <div className="space-y-1.5 text-[11px] leading-relaxed text-dim">
                <p className="text-badge font-medium text-fg">GamePilot 0.1.0</p>
                <p>Tauri 2 · React 19 · Python 引擎</p>
                <p className="text-faint">
                  桌面端工作流自动化：投屏 / 识别 / 步骤链 /
                  运行日志。设置只放常用项，其余入口仍在菜单和面板本身。
                </p>
              </div>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
}
