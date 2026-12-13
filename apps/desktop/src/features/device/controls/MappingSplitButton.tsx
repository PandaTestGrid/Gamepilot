/**
 * 「映射」连体按钮：左半开关键盘映射，右半 ▾ 弹出映射设置菜单。
 *
 * 菜单参考模拟器键位面板：编辑键位 / 方案（游戏档案）切换与就地改名 / 显示按键提示 / 透明度。
 * 左半保持原来的开关语义（标题、aria-pressed、点击进出），不改变既有交互。
 */
import { Check, ChevronDown, Clapperboard, CircleDot, Keyboard, Pencil, Plus } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { MappingHistoryMenu } from '@/features/device/controls/MappingHistoryMenu';
import { useDismissOnOutside } from '@/lib/hooks/use-dismiss-on-outside';
import { cn } from '@/lib/utils';
import { useDeviceStore } from '@/stores/device.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useDemoRecorderStore } from '@/stores/demoRecorder.store';
import { useDemoReplayStore } from '@/stores/demoReplay.store';

export function MappingSplitButton(): ReactNode {
  const enabled = useKeyboardMapStore((state) => state.enabled);
  const editing = useKeyboardMapStore((state) => state.editing);
  const setEnabled = useKeyboardMapStore((state) => state.setEnabled);
  const setEditing = useKeyboardMapStore((state) => state.setEditing);
  const recording = useDemoRecorderStore((state) => state.running);
  const recorded = useDemoRecorderStore((state) => state.count);
  const startRecording = useDemoRecorderStore((state) => state.start);
  const stopRecording = useDemoRecorderStore((state) => state.stop);
  const replayDirect = useDemoReplayStore((state) => state.replayDirect);
  const replaying = useDemoReplayStore((state) => state.replaying);
  const showHints = useKeyboardMapStore((state) => state.showHints);
  const setShowHints = useKeyboardMapStore((state) => state.setShowHints);
  const opacity = useKeyboardMapStore((state) => state.opacity);
  const setOpacity = useKeyboardMapStore((state) => state.setOpacity);
  const gridView = useDeviceStore((state) => state.gridView);
  const toggleGrid = useDeviceStore((state) => state.toggleGrid);
  const profiles = useGameProfileStore((state) => state.profiles);
  const activeId = useGameProfileStore((state) => state.activeId);
  const setActive = useGameProfileStore((state) => state.setActive);
  const addProfile = useGameProfileStore((state) => state.add);
  const updateProfile = useGameProfileStore((state) => state.update);
  const [open, setOpen] = useState(false);
  /** 正在就地改名的方案 id（改的是这一行自己的名字） */
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const closeMenu = (): void => {
    setOpen(false);
    setEditingProfileId(null);
  };
  const historyPortal = useRef<HTMLDivElement>(null);
  useDismissOnOutside(open, closeMenu, [root, panel, historyPortal]);
  // 菜单渲染到 body：停靠标签头会裁掉溢出内容，absolute 定位的菜单会被剪掉。
  useLayoutEffect(() => {
    if (!open) return;
    const place = (): void => {
      const bounds = root.current?.getBoundingClientRect();
      if (!bounds) return;
      const width = Math.min(224, window.innerWidth - 16);
      setPosition({
        top: Math.max(8, Math.min(bounds.bottom + 4, window.innerHeight - 120)),
        left: Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8)),
      });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  const enterEdit = (): void => {
    if (!enabled) setEnabled(true);
    if (gridView) toggleGrid();
    setEditing(true);
    closeMenu();
  };

  const createScheme = (): void => {
    addProfile({
      name: `方案 ${profiles.length + 1}`,
      packageName: '',
      note: '',
      joystick: { centerX: 0.18, centerY: 0.8, radius: 0.1 },
      buttons: [],
    });
    if (!enabled) setEnabled(true);
    closeMenu();
  };

  const saveName = (id: string): void => {
    const name = draftName.trim();
    if (name) updateProfile(id, { name });
    setEditingProfileId(null);
  };

  return (
    <div ref={root} className="relative flex shrink-0 items-center" data-testid="mapping-split-button">
      <button
        type="button"
        aria-pressed={enabled}
        title={enabled ? '键盘映射已开启' : '键盘映射已关闭'}
        onClick={() => setEnabled(!enabled)}
        className={cn(
          'flex h-5 items-center gap-1 rounded-l-sm border border-r-0 border-transparent px-1.5 text-badge whitespace-nowrap',
          enabled
            ? 'bg-brand/15 text-brand ring-1 ring-inset ring-brand/50'
            : 'text-dim hover:bg-raised hover:text-fg',
        )}
      >
        <Keyboard className="size-3" />
        映射
        <span
          aria-hidden="true"
          className={enabled ? 'size-1 rounded-full bg-brand' : 'size-1 rounded-full bg-faint'}
        />
      </button>
      <button
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label="映射设置"
        title="映射设置：方案 / 显示提示 / 透明度"
        onClick={() => {
          setEditingProfileId(null);
          setOpen((value) => !value);
        }}
        className={cn(
          'flex h-5 items-center border border-transparent px-1 text-dim hover:bg-raised hover:text-fg',
          !(editing && enabled) && 'rounded-r-sm',
          (open || enabled) && 'text-fg',
          enabled && 'bg-brand/15 ring-1 ring-inset ring-brand/50',
        )}
      >
        <ChevronDown className="size-3" />
      </button>

      {editing && enabled && (
        <button
          type="button"
          aria-label="完成键位编辑"
          onClick={() => { setEditing(false); closeMenu(); }}
          className="flex h-5 shrink-0 items-center gap-1 rounded-r-sm border border-brand/50 bg-brand/15 px-1.5 text-badge font-medium text-brand hover:bg-brand/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          <Check className="size-3" />
          完成
        </button>
      )}
      {open ? createPortal(
        <div
          ref={panel}
          role="dialog"
          aria-label="映射设置"
          style={position}
          className="fixed z-[60] max-h-[calc(100vh-16px)] w-[224px] max-w-[calc(100vw-16px)] overflow-y-auto rounded-sm border border-line bg-panel p-1 shadow-lg"
        >
          <div className="flex items-center gap-1 px-1 py-0.5">
            <button
              type="button"
              onClick={createScheme}
              className="flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-body text-dim hover:bg-raised hover:text-fg"
            >
              <Plus className="size-3" />
              新建
            </button>
            <span className="flex-1" />
            <button
              type="button"
              onClick={enterEdit}
              className="flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-body text-dim hover:bg-raised hover:text-fg"
            >
              <Pencil className="size-3" />
              编辑
            </button>
          </div>
          <div className="flex items-center gap-1 px-1 py-0.5">
            <button
              type="button"
              data-testid="mapping-demo-record"
              onClick={recording ? () => void stopRecording() : startRecording}
              className="flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-body text-dim hover:bg-raised hover:text-fg"
            >
              <CircleDot className="size-3" />
              {recording ? `停止录制 ${recorded}` : '录制示范'}
            </button>
            <button
              type="button"
              data-testid="mapping-demo-review"
              disabled={recording || replaying}
              onClick={() => {
                closeMenu();
                void replayDirect();
              }}
              className="flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-body text-dim hover:bg-raised hover:text-fg"
            >
              <Clapperboard className="size-3" />
              回放
            </button>
            <MappingHistoryMenu onSelect={closeMenu} portalRef={historyPortal} />
          </div>
          <div className="my-1 h-px bg-line" />
          <div className="px-1.5 py-1 text-badge text-faint">方案（游戏档案）</div>
          {profiles.length === 0 ? (
            <p className="px-1.5 py-1 text-[10px] text-faint">还没有游戏档案</p>
          ) : (
            profiles.map((profile) => {
              const selected = profile.id === activeId;
              const isEditing = editingProfileId === profile.id;
              return (
                <div
                  key={profile.id}
                  className={cn('flex items-center gap-1 rounded-sm px-1.5 py-1', selected && 'text-brand')}
                >
                  {isEditing ? (
                    <>
                      <span className="flex size-3 shrink-0 items-center justify-center">
                        {selected ? '✓' : ''}
                      </span>
                      <input
                        autoFocus
                        aria-label="方案名称"
                        value={draftName}
                        maxLength={24}
                        onChange={(event) => setDraftName(event.target.value)}
                        onBlur={() => saveName(profile.id)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
                        }}
                        className="h-5 min-w-0 flex-1 rounded-sm border border-brand bg-canvas px-1 text-body text-fg focus:outline-none"
                      />
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        aria-checked={selected}
                        role="menuitemradio"
                        onClick={() => {
                          setActive(profile.id);
                          if (!enabled) setEnabled(true);
                          closeMenu();
                        }}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-body hover:text-fg"
                      >
                        <span className="flex size-3 shrink-0 items-center justify-center">
                          {selected ? '✓' : ''}
                        </span>
                        <span className="min-w-0 flex-1 truncate">{profile.name}</span>
                      </button>
                      <button
                        type="button"
                        title="编辑方案名"
                        aria-label={`编辑方案名 ${profile.name}`}
                        onClick={() => {
                          setDraftName(profile.name);
                          setEditingProfileId(profile.id);
                        }}
                        className="flex size-5 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
                      >
                        <Pencil className="size-3" />
                      </button>
                    </>
                  )}
                </div>
              );
            })
          )}

          <div className="my-1 h-px bg-line" />
          <label className="flex items-center justify-between gap-2 px-1.5 py-1 text-body">
            <span>显示按键提示</span>
            <input
              type="checkbox"
              aria-label="显示按键提示"
              checked={showHints}
              onChange={(event) => setShowHints(event.target.checked)}
              className="size-3.5 accent-[var(--brand,#4c8dff)]"
            />
          </label>

          <div className="px-1.5 py-1 text-body">
            <div className="flex items-center justify-between">
              <span>透明度</span>
              <span className="text-[10px] text-faint">{Math.round(opacity * 100)}%</span>
            </div>
            <input
              type="range"
              aria-label="映射透明度"
              min={20}
              max={100}
              step={5}
              value={Math.round(opacity * 100)}
              onChange={(event) => setOpacity(Number(event.target.value) / 100)}
              className="mt-1 w-full"
            />
          </div>
        </div>,
        document.body,
      ) : null}
    </div>
  );
}
