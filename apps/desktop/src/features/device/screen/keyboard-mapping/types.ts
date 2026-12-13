/** 键位画布 / 属性面板共用的类型与编辑模型（归一化坐标）。 */
import type {
  Dispatch,
  MutableRefObject,
  PointerEvent as ReactPointerEvent,
  RefObject,
  SetStateAction,
} from 'react';

import type { DirectionKeys } from '@/lib/input/keyboard-mapping-keys';
import type { GameProfile, KeyBinding } from '@/stores/gameProfile.store';

export interface ImageBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export type Selection = 'joystick' | 'camera' | number;

export interface DragState {
  selection: Selection;
  startX: number;
  startY: number;
  x: number;
  y: number;
}

export interface MenuAnchor {
  readonly x: number;
  readonly y: number;
}

export type PlacingMode = 'button' | 'joystick' | 'camera' | null;

export interface DirectionCapture {
  readonly target: 'joystick' | 'camera';
  readonly dir: keyof DirectionKeys;
}

/** 画布与属性面板共同消费的编辑模型（状态 + 派生值 + 操作）。 */
export interface KeyboardMappingEditorModel {
  box: ImageBox | null;
  editing: boolean;
  showHints: boolean;
  opacity: number;
  selection: Selection;
  setSelection: Dispatch<SetStateAction<Selection>>;
  placing: PlacingMode;
  setPlacing: Dispatch<SetStateAction<PlacingMode>>;
  capturing: number | null;
  setCapturing: Dispatch<SetStateAction<number | null>>;
  capturingDir: DirectionCapture | null;
  setCapturingDir: Dispatch<SetStateAction<DirectionCapture | null>>;
  editingLabel: number | null;
  setEditingLabel: Dispatch<SetStateAction<number | null>>;
  editingCameraLabel: boolean;
  setEditingCameraLabel: Dispatch<SetStateAction<boolean>>;
  menu: MenuAnchor | null;
  setMenu: Dispatch<SetStateAction<MenuAnchor | null>>;
  showProperties: boolean;
  setShowProperties: Dispatch<SetStateAction<boolean>>;
  error: string;
  setError: Dispatch<SetStateAction<string>>;
  rootRef: RefObject<HTMLDivElement | null>;
  dragRef: MutableRefObject<DragState | null>;
  newControlRef: MutableRefObject<PlacingMode>;
  snapshotRef: MutableRefObject<GameProfile | null>;
  profile: GameProfile | null;
  profiles: readonly GameProfile[];
  activeId: string | null;
  buttons: readonly KeyBinding[];
  camera: GameProfile['camera'] | null;
  joystickKeys: DirectionKeys;
  cameraKeys: DirectionKeys;
  center: { x: number; y: number };
  radius: number;
  vector: { dx: number; dy: number };
  pressedKeys: string[];
  selectedButton: KeyBinding | null;
  selectedX: number;
  selectedY: number;
  ringSize: number;
  update: (patch: Partial<Omit<GameProfile, 'id'>>) => void;
  updateButton: (index: number, patch: Partial<KeyBinding>) => void;
  move: (target: Selection, x: number, y: number) => void;
  select: (target: Selection) => void;
  finish: () => void;
  remove: () => void;
  startDrag: (event: ReactPointerEvent<HTMLElement>, target: Selection, x: number, y: number) => void;
  dragMove: (event: ReactPointerEvent<HTMLElement>) => void;
  endDrag: (event: ReactPointerEvent<HTMLElement>) => void;
  addAt: (x: number, y: number, mode?: PlacingMode) => void;
}
