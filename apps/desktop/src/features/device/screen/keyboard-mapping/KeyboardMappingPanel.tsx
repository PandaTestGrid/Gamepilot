/** 键位属性面板（右栏 / 独立窗口 portal 宿主）。 */
import {
  Check,
  Crosshair,
  Eye,
  Keyboard,
  Move,
  MousePointer2,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type { ReactNode } from 'react';

import { MODEL_KEY_OPTIONS } from '@/lib/ai/gamescaling';
import { directionKeyLabel, mappingKeyLabel } from '@/lib/input/keyboard-mapping-keys';
import { useGameProfileStore } from '@/stores/gameProfile.store';

import type { KeyboardMappingEditorModel } from './types';

export function KeyboardMappingPanel({ model }: { readonly model: KeyboardMappingEditorModel }): ReactNode {
  const {
    activeId,
    box,
    buttons,
    camera,
    cameraKeys,
    capturing,
    capturingDir,
    center,
    editing,
    error,
    finish,
    joystickKeys,
    move,
    placing,
    profile,
    profiles,
    radius,
    remove,
    select,
    selectedButton,
    selectedX,
    selectedY,
    selection,
    setCapturing,
    setCapturingDir,
    setError,
    setPlacing,
    setShowProperties,
    showProperties,
    snapshotRef,
    update,
    updateButton,
  } = model;

  if (!(editing && showProperties)) return null;

  /** 摇杆 / 镜头的四方向改键行（点一下，再按键盘上的键）。 */
  const directionKeysField = (target: 'joystick' | 'camera', keys: typeof joystickKeys): ReactNode => (
    <div className="mapping-field">
      <span>方向键</span>
      <div className="flex gap-1">
        {(['up', 'left', 'down', 'right'] as const).map((dir) => {
          const active = capturingDir?.target === target && capturingDir.dir === dir;
          return (
            <button
              key={dir}
              type="button"
              aria-pressed={active}
              aria-label={`${target === 'joystick' ? '移动' : '镜头'}方向键 ${dir}`}
              onClick={() => {
                setCapturingDir(active ? null : { target, dir });
                setError('');
              }}
              className="h-6 flex-1 rounded-sm border border-line bg-canvas px-1 text-badge text-fg hover:border-brand focus:outline-none"
            >
              {active ? '…' : directionKeyLabel(keys[dir])}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <aside
      className="mapping-editor"
      aria-label="键位编辑器"
      onFocusCapture={(e) => {
        if (e.target.matches('input, select')) {
          setCapturing(null);
          setError('');
        }
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <header className="mapping-editor-header">
        <Keyboard />
        <div>
          <strong>属性</strong>
        </div>
        <button
          type="button"
          className="mapping-icon-button"
          aria-label="收起属性"
          onClick={() => setShowProperties(false)}
        >
          <X />
        </button>
      </header>
      <div className="mapping-editor-scroll">
        <label className="mapping-field">
          游戏方案
          <select
            value={activeId ?? ''}
            onChange={(e) => useGameProfileStore.getState().setActive(e.target.value)}
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <section className="mapping-section" aria-label="添加键位">
          <div className="mapping-section-title">
            <strong>添加控件</strong>
          </div>
          <div className="mapping-tools">
            <button
              type="button"
              data-testid="mapping-add-button"
              aria-pressed={placing === 'button'}
              disabled={!box}
              onClick={() => {
                setPlacing(placing === 'button' ? null : 'button');
                setCapturing(null);
              }}
            >
              <MousePointer2 />
              <span>按键</span>
              <Plus />
            </button>
            <button
              type="button"
              aria-pressed={placing === 'joystick'}
              disabled={!box}
              onClick={() => {
                setPlacing(placing === 'joystick' ? null : 'joystick');
                setCapturing(null);
              }}
            >
              <Move />
              <span>方向移动</span>
              <Plus />
            </button>
            <button
              type="button"
              aria-pressed={placing === 'camera'}
              disabled={!box}
              onClick={() => {
                setPlacing(placing === 'camera' ? null : 'camera');
                setCapturing(null);
              }}
            >
              <Crosshair />
              <span>镜头</span>
              <Plus />
            </button>
          </div>
          {placing ? (
            <p className="mapping-notice" role="status">
              点击游戏画面放置{placing === 'button' ? '按键' : placing === 'camera' ? '镜头' : '摇杆'}。
              <button type="button" onClick={() => setPlacing(null)}>
                取消
              </button>
            </p>
          ) : null}
          {!box ? <p className="mapping-help">等待游戏画面后即可放置键位。</p> : null}
        </section>
        <section className="mapping-section" aria-label="映射列表">
          <div className="mapping-section-title">
            <strong>已配置键位</strong>
            <span>{buttons.length + (profile?.joystick.enabled === false ? 0 : 1) + (camera ? 1 : 0)} 个控件</span>
          </div>
          <div className="mapping-list">
            {profile?.joystick.enabled !== false && <button
              type="button"
              className="mapping-list-row"
              aria-pressed={selection === 'joystick'}
              onClick={() => select('joystick')}
            >
              <span className="mapping-key-mini">WASD</span>
              <span>
                方向移动
              </span>
              <Move />
            </button>}
            {camera ? (
              <button
                type="button"
                className="mapping-list-row"
                aria-pressed={selection === 'camera'}
                onClick={() => select('camera')}
              >
                <span className="mapping-key-mini">CAM</span>
                <span>
                  {camera.label || '镜头'}
                </span>
                <Eye />
              </button>
            ) : null}
            {buttons.map((b, i) => (
              <button
                type="button"
                className="mapping-list-row"
                key={i}
                aria-pressed={selection === i}
                onClick={() => select(i)}
              >
                <span className="mapping-key-mini">{mappingKeyLabel(b.key)}</span>
                <span>
                  {b.label || '未命名按键'}
                </span>
                <MousePointer2 />
              </button>
            ))}
          </div>
        </section>
        <section className="mapping-section" aria-label="控件属性">
          <div className="mapping-section-title">
            <strong>{selectedButton ? '按键属性' : selection === 'camera' ? '镜头属性' : '摇杆属性'}</strong>
            <span>实时保存</span>
          </div>
          {selectedButton ? (
            <>
              <label className="mapping-field">
                动作名称
                <input
                  maxLength={24}
                  value={selectedButton.label}
                  onChange={(e) => updateButton(selection as number, { label: e.target.value })}
                />
              </label>
              <div className="mapping-field">
                <span>绑定按键</span>
                <button
                  type="button"
                  className="mapping-capture"
                  aria-pressed={capturing === selection}
                  onClick={() => {
                    setCapturing(capturing === selection ? null : (selection as number));
                    setError('');
                  }}
                >
                  <Keyboard />
                  {capturing === selection ? '请按下键盘按键…' : mappingKeyLabel(selectedButton.key)}
                  <span>{capturing === selection ? 'Esc 取消' : '点击改键'}</span>
                </button>
              </div>
              <label className="mapping-field">
                模型键
                <select
                  data-testid="mapping-button-model-key"
                  value={selectedButton.modelKey ?? ''}
                  onChange={(e) =>
                    updateButton(selection as number, {
                      modelKey: e.target.value === '' ? undefined : e.target.value,
                    })
                  }
                >
                  <option value="">自动（{mappingKeyLabel(selectedButton.key)}）</option>
                  {MODEL_KEY_OPTIONS.map((token) => (
                    <option key={token} value={token}>
                      {token}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : selection === 'camera' ? (
            <>
              <label className="mapping-field">
                镜头名称
                <input
                  maxLength={24}
                  value={camera?.label ?? '镜头'}
                  onChange={(e) =>
                    update({
                      camera: {
                        ...(camera ?? { centerX: 0.75, centerY: 0.5 }),
                        label: e.target.value,
                      },
                    })
                  }
                />
              </label>
              {directionKeysField('camera', cameraKeys)}
            </>
          ) : (
            <>
              {directionKeysField('joystick', joystickKeys)}
              <label className="mapping-field">
                移动半径 <span className="mapping-value">{Math.round(radius * 100)}%</span>
                <input
                  aria-label="移动半径"
                  type="range"
                  min="2"
                  max="40"
                  step="1"
                  value={Math.round(radius * 100)}
                  onChange={(e) =>
                    update({
                      joystick: {
                        centerX: center.x,
                        centerY: center.y,
                        radius: Number(e.target.value) / 100,
                      },
                    })
                  }
                />
              </label>
            </>
          )}
          <div className="mapping-position-fields">
            {(['X', 'Y'] as const).map((axis) => (
              <label className="mapping-field" key={axis}>
                {axis} 位置 (%)
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="0.1"
                  value={Number(((axis === 'X' ? selectedX : selectedY) * 100).toFixed(1))}
                  onChange={(e) => {
                    if (e.target.value !== '' && Number.isFinite(e.target.valueAsNumber))
                      move(
                        selection,
                        axis === 'X' ? e.target.valueAsNumber / 100 : selectedX,
                        axis === 'Y' ? e.target.valueAsNumber / 100 : selectedY,
                      );
                  }}
                />
              </label>
            ))}
          </div>
          {selectedButton ? (
            <button type="button" className="mapping-delete" onClick={remove}>
              <Trash2 />
              删除此按键
            </button>
          ) : null}
          {error ? (
            <p role="alert" className="mapping-error">
              {error}
            </p>
          ) : null}
        </section>
      </div>
      <footer className="mapping-editor-footer">
        <button
          type="button"
          className="mapping-revert"
          onClick={() => {
            if (snapshotRef.current && profile?.id === snapshotRef.current.id) {
              update({ joystick: snapshotRef.current.joystick, buttons: snapshotRef.current.buttons ?? [] });
              select('joystick');
            }
          }}
          title="恢复进入编辑时的键位"
        >
          <RotateCcw />
          撤销本次修改
        </button>
        <button type="button" className="mapping-done" onClick={finish}>
          <Check />
          完成
        </button>
      </footer>
    </aside>
  );
}
