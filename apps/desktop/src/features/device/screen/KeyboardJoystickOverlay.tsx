/** 游戏画面上的键位画布与独立属性面板，共用归一化坐标。 */
import { type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  DEFAULT_CAMERA_KEYS,
  DEFAULT_JOYSTICK_KEYS,
  isMovementKey,
  mappingKeyLabel,
  normalizeDirectionKey,
  normalizeMappingKey,
  type DirectionKeys,
} from '@/lib/input/keyboard-mapping-keys';
import { supportsKeyboardMapping } from '@/lib/device/device-kinds';
import { useDeviceStore } from '@/stores/device.store';
import { useGameProfileStore, type GameProfile, type KeyBinding } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';

import { KeyboardMappingCanvas } from './keyboard-mapping/KeyboardMappingCanvas';
import { KeyboardMappingPanel } from './keyboard-mapping/KeyboardMappingPanel';
import type { ImageBox, KeyboardMappingEditorModel, Selection } from './keyboard-mapping/types';
import './keyboard-mapping.css';

const clamp = (value: number): number => Math.min(1, Math.max(0, value));

export function KeyboardJoystickOverlay({
  box,
  panelHost,
}: {
  readonly box: ImageBox | null;
  readonly panelHost?: HTMLElement | null;
}): ReactNode {
  const enabled = useKeyboardMapStore((s) => s.enabled);
  const editing = useKeyboardMapStore((s) => s.editing);
  const showHints = useKeyboardMapStore((s) => s.showHints);
  const opacity = useKeyboardMapStore((s) => s.opacity);
  const manualCenter = useKeyboardMapStore((s) => s.center);
  const manualRadius = useKeyboardMapStore((s) => s.radius);
  const manualVector = useKeyboardMapStore((s) => s.vector);
  const manualKeys = useKeyboardMapStore((s) => s.pressedKeys);
  const feedback = useKeyboardMapStore((s) => s.aiFeedback);
  const deviceId = useDeviceStore((s) => s.activeId);
  // PC 本机窗口不做键盘映射：即使全局 enabled=true（之前在手机上开着）也不显示摇杆 / 按键遮罩
  const mappingSupported = useDeviceStore((s) => {
    const device = s.devices.find((item) => item.id === s.activeId);
    return device ? supportsKeyboardMapping(device.kind) : true;
  });
  const profiles = useGameProfileStore((s) => s.profiles);
  const activeId = useGameProfileStore((s) => s.activeId);
  const profile = profiles.find((p) => p.id === activeId) ?? null;
  const aiFeedback = feedback?.deviceId === deviceId && feedback.profileId === activeId ? feedback : null;
  const center =
    aiFeedback && profile ? { x: profile.joystick.centerX, y: profile.joystick.centerY } : manualCenter;
  const radius = profile ? profile.joystick.radius : manualRadius;
  const vector = aiFeedback?.vector ?? manualVector;
  const pressedKeys = [...manualKeys, ...(aiFeedback?.keys ?? [])];
  const [selection, setSelection] = useState<Selection>('joystick');
  const [placing, setPlacing] = useState<'button' | 'joystick' | 'camera' | null>(null);
  const [capturing, setCapturing] = useState<number | null>(null);
  /** 正在改「摇杆 / 镜头」某个方向的键 */
  const [capturingDir, setCapturingDir] = useState<{
    readonly target: 'joystick' | 'camera';
    readonly dir: keyof DirectionKeys;
  } | null>(null);
  const [editingLabel, setEditingLabel] = useState<number | null>(null);
  const [editingCameraLabel, setEditingCameraLabel] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [showProperties, setShowProperties] = useState(false);
  const newControl = useRef<'button' | 'joystick' | 'camera' | null>(null);
  const [error, setError] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<{ selection: Selection; startX: number; startY: number; x: number; y: number } | null>(
    null,
  );
  const snapshot = useRef<GameProfile | null>(null);
  const wasEditing = useRef(false);
  const buttons = profile?.buttons ?? [];
  const camera = profile?.camera ?? null;
  const joystickKeys: DirectionKeys = { ...DEFAULT_JOYSTICK_KEYS, ...(profile?.joystick?.keys ?? {}) };
  const cameraKeys: DirectionKeys = { ...DEFAULT_CAMERA_KEYS, ...(camera?.keys ?? {}) };
  const update = (patch: Partial<Omit<GameProfile, 'id'>>): void => {
    if (profile) useGameProfileStore.getState().update(profile.id, patch);
  };
  const updateButton = (index: number, patch: Partial<KeyBinding>): void => {
    update({ buttons: buttons.map((button, i) => (i === index ? { ...button, ...patch } : button)) });
  };
  const move = (target: Selection, x: number, y: number): void => {
    if (target === 'joystick') {
      useKeyboardMapStore.getState().setJoystick({ x: clamp(x), y: clamp(y) }, radius);
      update({ joystick: { ...profile?.joystick, centerX: clamp(x), centerY: clamp(y), radius } });
    } else if (target === 'camera') {
      update({ camera: { ...camera, centerX: clamp(x), centerY: clamp(y) } });
    } else updateButton(target, { x: clamp(x), y: clamp(y) });
  };

  useEffect(() => {
    if (editing && !profile) {
      useGameProfileStore.getState().add({
        name: '默认游戏',
        packageName: '',
        note: '',
        joystick: { centerX: center.x, centerY: center.y, radius },
        buttons: [],
      });
    }
  }, [editing, profile, center.x, center.y, radius]);

  // The external store owns edit sessions; synchronize local tools at session/profile boundaries.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (editing && profile && (!wasEditing.current || snapshot.current?.id !== profile.id)) {
      snapshot.current = profile;
      wasEditing.current = true;
      setSelection('joystick');
      setCapturing(null);
      setEditingLabel(null);
      setEditingCameraLabel(false);
      setPlacing(null);
      setMenu(null);
      setShowProperties(false);
      drag.current = null;
      newControl.current = null;
      setError('');
    }
    if (!editing) {
      wasEditing.current = false;
      setCapturing(null);
      setEditingLabel(null);
      setEditingCameraLabel(false);
      setPlacing(null);
      setMenu(null);
      newControl.current = null;
      drag.current = null;
    }
  }, [editing, profile]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    if (!editing || capturing === null || !profile) return;
    const onKey = (event: KeyboardEvent): void => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      if (event.key === 'Escape') {
        setCapturing(null);
        setError('');
        return;
      }
      const key = normalizeMappingKey(event.key);
      if (
        !key ||
        event.metaKey ||
        (event.ctrlKey && event.key !== 'Control') ||
        (event.altKey && event.key !== 'Alt') ||
        (event.shiftKey && event.key !== 'Shift')
      ) {
        setError(
          isMovementKey(event.key)
            ? 'WASD 与方向键已用于移动，请换一个按键。'
            : '请使用单个字母、数字、空格、功能键或修饰键。',
        );
        return;
      }
      if ((profile.buttons ?? []).some((b, i) => i !== capturing && b.key.toLowerCase() === key)) {
        setError(`${mappingKeyLabel(key)} 已被占用，请换一个按键。`);
        return;
      }
      useGameProfileStore.getState().update(profile.id, {
        buttons: (profile.buttons ?? []).map((b, i) => (i === capturing ? { ...b, key } : b)),
      });
      setCapturing(null);
      setError('');
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editing, capturing, profile]);

  // 改「摇杆 / 镜头」某个方向的键：按下哪个键就用哪个。
  useEffect(() => {
    if (!editing || capturingDir === null || !profile) return;
    const onKey = (event: KeyboardEvent): void => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      if (event.key === 'Escape') {
        setCapturingDir(null);
        setError('');
        return;
      }
      const key = normalizeDirectionKey(event.key);
      if (!key) {
        setError('不支持的按键：用字母 / 数字 / 方向键 / 空格等。');
        return;
      }
      const current =
        capturingDir.target === 'joystick'
          ? { ...DEFAULT_JOYSTICK_KEYS, ...(profile.joystick?.keys ?? {}) }
          : { ...DEFAULT_CAMERA_KEYS, ...(profile.camera?.keys ?? {}) };
      const next: DirectionKeys = { ...current, [capturingDir.dir]: key };
      if (new Set(Object.values(next)).size !== 4) {
        setError('这个按键已被另一个方向占用。');
        return;
      }
      if (capturingDir.target === 'joystick') {
        useGameProfileStore.getState().update(profile.id, {
          joystick: { ...profile.joystick, keys: next },
        });
      } else {
        const cam = profile.camera ?? { centerX: 0.75, centerY: 0.5 };
        useGameProfileStore.getState().update(profile.id, { camera: { ...cam, keys: next } });
      }
      setCapturingDir(null);
      setError('');
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editing, capturingDir, profile]);

  useEffect(() => {
    if (!editing) return;
    const cancel = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setMenu(null);
      setPlacing(null);
      newControl.current = null;
      drag.current = null;
    };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, [editing]);

  if (!mappingSupported || (!enabled && !aiFeedback)) return null;

  const selectedButton = typeof selection === 'number' ? (buttons[selection] ?? null) : null;
  const selectedX = selection === 'camera' && camera ? camera.centerX : (selectedButton?.x ?? center.x);
  const selectedY = selection === 'camera' && camera ? camera.centerY : (selectedButton?.y ?? center.y);
  const select = (target: Selection): void => {
    setSelection(target);
    setCapturing(null);
    setError('');
    setPlacing(null);
  };
  const finish = (): void => useKeyboardMapStore.getState().setEditing(false);
  const remove = (): void => {
    if (selection === 'joystick') {
      update({ joystick: { ...profile?.joystick, centerX: center.x, centerY: center.y, radius, enabled: false } });
      setCapturing(null);
      setError('');
      return;
    }
    if (selection === 'camera') {
      update({ camera: undefined });
      setSelection('joystick');
      setCapturing(null);
      setError('');
      return;
    }
    if (typeof selection !== 'number') return;
    update({ buttons: buttons.filter((_, i) => i !== selection) });
    setSelection('joystick');
    setCapturing(null);
    setError('');
  };
  const startDrag = (
    event: ReactPointerEvent<HTMLElement>,
    target: Selection,
    x: number,
    y: number,
  ): void => {
    event.stopPropagation();
    if (!editing || event.button !== 0) return;
    select(target);
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { selection: target, startX: event.clientX, startY: event.clientY, x, y };
  };
  const dragMove = (event: ReactPointerEvent<HTMLElement>): void => {
    event.stopPropagation();
    const current = drag.current;
    if (!current || !box) return;
    move(
      current.selection,
      current.x + (event.clientX - current.startX) / box.width,
      current.y + (event.clientY - current.startY) / box.height,
    );
  };
  const endDrag = (event: ReactPointerEvent<HTMLElement>): void => {
    event.stopPropagation();
    drag.current = null;
  };
  const addAt = (x: number, y: number, mode: 'button' | 'joystick' | 'camera' | null = placing): void => {
    if (!mode || !Number.isFinite(x) || !Number.isFinite(y)) return;
    setMenu(null);
    if (mode === 'joystick') {
      update({ joystick: { ...profile?.joystick, enabled: true, centerX: clamp(x), centerY: clamp(y), radius } });
      useKeyboardMapStore.getState().setJoystick({ x: clamp(x), y: clamp(y) }, radius);
      select('joystick');
      return;
    }
    if (mode === 'camera') {
      update({ camera: { ...camera, centerX: clamp(x), centerY: clamp(y) } });
      setPlacing(null);
      setError('');
      return;
    }
    const key = [
      'j',
      'k',
      'l',
      'u',
      'i',
      'o',
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '0',
      ' ',
      'f',
      'g',
      'h',
    ].find((key) => !buttons.some((b) => b.key === key));
    if (!key) {
      setError('常用按键已用完，请先修改或删除已有键位。');
      return;
    }
    update({
      buttons: [...buttons, { key, label: '按键', x: clamp(x), y: clamp(y) }],
    });
    setSelection(buttons.length);
    setPlacing(null);
    setCapturing(buttons.length);
    setError('');
  };
  const ringSize = box ? Math.max(48, Math.min(104, Math.min(box.width, box.height) * radius * 2)) : 48;

  const model: KeyboardMappingEditorModel = {
    box,
    editing,
    showHints,
    opacity,
    selection,
    setSelection,
    placing,
    setPlacing,
    capturing,
    setCapturing,
    capturingDir,
    setCapturingDir,
    editingLabel,
    setEditingLabel,
    editingCameraLabel,
    setEditingCameraLabel,
    menu,
    setMenu,
    showProperties,
    setShowProperties,
    error,
    setError,
    rootRef: root,
    dragRef: drag,
    newControlRef: newControl,
    snapshotRef: snapshot,
    profile,
    profiles,
    activeId,
    buttons,
    camera,
    joystickKeys,
    cameraKeys,
    center,
    radius,
    vector,
    pressedKeys,
    selectedButton,
    selectedX,
    selectedY,
    ringSize,
    update,
    updateButton,
    move,
    select,
    finish,
    remove,
    startDrag,
    dragMove,
    endDrag,
    addAt,
  };

  return (
    <>
      <KeyboardMappingCanvas model={model} />
      {editing && showProperties ? (
        panelHost ? (
          createPortal(<KeyboardMappingPanel model={model} />, panelHost)
        ) : (
          <KeyboardMappingPanel model={model} />
        )
      ) : null}
    </>
  );
}
