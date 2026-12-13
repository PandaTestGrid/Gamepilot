/** 画面上的键位画布（摇杆 / 按键 / 镜头标记与拖拽）。 */
import { Crosshair, Move, MousePointer2, Plus, Settings2, X } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';

import { mappingKeyLabel, normalizeMappingKey } from '@/lib/input/keyboard-mapping-keys';

import { CameraMappingControl } from '../CameraMappingControl';
import type { KeyboardMappingEditorModel } from './types';

const clamp = (value: number): number => Math.min(1, Math.max(0, value));

export function KeyboardMappingCanvas({ model }: { readonly model: KeyboardMappingEditorModel }): ReactNode {
  const {
    addAt,
    box,
    buttons,
    camera,
    cameraKeys,
    capturing,
    capturingDir,
    center,
    dragMove,
    dragRef,
    editing,
    editingCameraLabel,
    editingLabel,
    endDrag,
    error,
    menu,
    newControlRef,
    opacity,
    placing,
    pressedKeys,
    remove,
    ringSize,
    radius,
    profile,
    rootRef,
    select,
    selectedButton,
    selectedX,
    selectedY,
    selection,
    setCapturing,
    setCapturingDir,
    setEditingCameraLabel,
    setEditingLabel,
    setError,
    setMenu,
    setPlacing,
    setSelection,
    setShowProperties,
    showHints,
    showProperties,
    startDrag,
    update,
    updateButton,
    vector,
  } = model;

  if (!box) return null;
  // A typical 280px phone preview uses the original 32px keys; keep smaller tiles legible.
  // This display-only scale must never depend on the joystick movement radius.
  const controlScale = Math.max(0.85, Math.min(1.5, Math.min(box.width, box.height) / 280));

  return (
    <div
      ref={rootRef}
      data-testid="keyboard-joystick-overlay"
      className={`mapping-overlay ${editing ? 'is-editing' : ''} ${placing ? 'is-placing' : ''}`}
      style={{
        left: box.left,
        top: box.top,
        width: box.width,
        height: box.height,
        opacity: editing ? 1 : opacity,
        display: !editing && !showHints ? 'none' : undefined,
        '--mapping-control-scale': controlScale,
      } as CSSProperties}
      onContextMenu={(event) => {
        if (!editing) return;
        event.preventDefault();
        event.stopPropagation();
        const bounds = event.currentTarget.getBoundingClientRect();
        setMenu({
          x: clamp((event.clientX - bounds.left) / (bounds.width || box.width)),
          y: clamp((event.clientY - bounds.top) / (bounds.height || box.height)),
        });
        setCapturing(null);
        setPlacing(null);
      }}
      onDragOver={(event) => {
        if (editing && newControlRef.current) {
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDrop={(event) => {
        if (!editing || !newControlRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        const bounds = event.currentTarget.getBoundingClientRect();
        addAt(
          (event.clientX - bounds.left) / (bounds.width || box.width),
          (event.clientY - bounds.top) / (bounds.height || box.height),
          newControlRef.current,
        );
        newControlRef.current = null;
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setMenu(null);
          setPlacing(null);
        }
      }}
      onPointerDown={(event) => {
        if (!editing) return;
        event.stopPropagation();
        setMenu(null);
        if (placing && event.button === 0) {
          const bounds = event.currentTarget.getBoundingClientRect();
          addAt((event.clientX - bounds.left) / bounds.width, (event.clientY - bounds.top) / bounds.height);
        }
      }}
      onPointerMove={(event) => {
        if (editing) event.stopPropagation();
      }}
      onPointerUp={(event) => {
        if (editing) event.stopPropagation();
      }}
      onMouseDown={(event) => {
        if (editing) event.stopPropagation();
      }}
      onMouseMove={(event) => {
        if (editing) event.stopPropagation();
      }}
      onMouseUp={(event) => {
        if (editing) event.stopPropagation();
      }}
    >
      {editing ? (
        <>
          <div className="mapping-canvas-label" onPointerDown={(e) => e.stopPropagation()}>
            <button
              type="button"
              aria-label="添加事件"
              onClick={() => setMenu(menu ? null : { x: 0.04, y: 0.1 })}
            >
              <Plus size={12} />
            </button>
            <button type="button" aria-label="键位属性" onClick={() => setShowProperties(!showProperties)}>
              <Settings2 size={12} />
            </button>
          </div>
          {error && !showProperties ? (
            <div role="alert" className="mapping-canvas-error">
              {error}
            </div>
          ) : null}
          {menu ? (
            <div
              role="menu"
              aria-label="添加事件"
              className="mapping-event-menu"
              style={{
                left: Math.max(0, Math.min(menu.x * box.width, box.width - Math.min(180, box.width))),
                top: Math.max(0, Math.min(menu.y * box.height, box.height - 82)),
                maxWidth: box.width,
              }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              {(
                [
                  ['button', MousePointer2, '按键'],
                  ['joystick', Move, '方向移动'],
                  ['camera', Crosshair, '镜头'],
                ] as const
              ).map(([mode, Icon, label]) => (
                <button
                  key={mode}
                  role="menuitem"
                  type="button"
                  draggable
                  onDragStart={(e) => {
                    newControlRef.current = mode;
                    e.dataTransfer.setData('application/x-gamepilot-mapping', mode);
                    e.dataTransfer.effectAllowed = 'copy';
                  }}
                  onDragEnd={() => {
                    newControlRef.current = null;
                  }}
                  onClick={() => addAt(menu.x, menu.y, mode)}
                >
                  <Icon />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          ) : null}
          <div
            className="mapping-marker-actions"
            style={{
              left: Math.max(
                0,
                Math.min(
                  selectedX * box.width + (selection === 'joystick' ? ringSize / 2 : 18),
                  box.width - 44,
                ),
              ),
              top: Math.max(0, Math.min(selectedY * box.height - 20, box.height - 20)),
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {selectedButton || selection === 'camera' ? (
              <button type="button" aria-label="删除选中键位" onClick={remove}>
                <X />
              </button>
            ) : null}
            <button
              type="button"
              aria-label="设置选中键位"
              onClick={() => setShowProperties(!showProperties)}
            >
              <Settings2 />
            </button>
          </div>
        </>
      ) : null}
      {profile?.joystick.enabled !== false && <button
        type="button"
        tabIndex={editing ? 0 : -1}
        aria-label="方向移动摇杆"
        aria-pressed={editing && selection === 'joystick'}
        data-testid="joystick-ring"
        className={`mapping-joystick ${vector.dx || vector.dy ? 'is-active' : ''}`}
        style={{
          left: center.x * box.width,
          top: center.y * box.height,
          width: ringSize,
          height: ringSize,
        }}
        onPointerDown={(e) => startDrag(e, 'joystick', center.x, center.y)}
        onPointerMove={dragMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={() => {
          dragRef.current = null;
        }}
        onClick={() => {
          if (editing) select('joystick');
        }}
      >
        <kbd className="mapping-dir mapping-dir-w">W</kbd>
        <kbd className="mapping-dir mapping-dir-a">A</kbd>
        <kbd className="mapping-dir mapping-dir-s">S</kbd>
        <kbd className="mapping-dir mapping-dir-d">D</kbd>
        <span
          className="mapping-joystick-knob"
          style={{ left: `${50 + vector.dx * 28}%`, top: `${50 + vector.dy * 28}%` }}
        >
          <Move />
        </span>
      </button>}
      {editing && profile?.joystick.enabled !== false && <div
        className="mapping-joystick-tools"
        style={{ left: center.x * box.width, top: center.y * box.height, width: ringSize, height: ringSize }}
        onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}
      >
        <button type="button" aria-label="删除方向移动" className="mapping-joystick-remove" onClick={() => { select('joystick'); update({ joystick: { ...profile?.joystick, centerX: center.x, centerY: center.y, radius, enabled: false } }); }}><X size={12} /></button>
        {selection === 'joystick' && <label className="mapping-joystick-radius" title="移动半径">
          <span>{Math.round(radius * 100)}%</span>
          <input aria-label="移动半径" type="range" min={0.03} max={0.3} step={0.01} value={radius}
            onChange={(event) => update({ joystick: { ...profile?.joystick, centerX: center.x, centerY: center.y, radius: Number(event.target.value) } })} />
        </label>}
      </div>}
      {buttons.map((b, i) => (
        <button
          type="button"
          tabIndex={editing ? 0 : -1}
          key={i}
          data-testid={`mapping-button-${i}`}
          className={`mapping-marker ${!editing && pressedKeys.includes(normalizeMappingKey(b.key) ?? b.key) ? 'is-active' : ''}`}
          aria-label={`${b.label} ${mappingKeyLabel(b.key)}`}
          aria-pressed={editing && selection === i}
          style={{ left: b.x * box.width, top: b.y * box.height }}
          onPointerDown={(e) => startDrag(e, i, b.x, b.y)}
          onPointerMove={dragMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={() => {
            dragRef.current = null;
          }}
          onClick={() => {
            if (editing) select(i);
          }}
          onDoubleClick={() => {
            if (editing) {
              setSelection(i);
              setCapturing(i);
            }
          }}
        >
          <kbd>{capturing === i ? '…' : mappingKeyLabel(b.key)}</kbd>
        </button>
      ))}
      {editing
        ? buttons.map((b, i) =>
            editingLabel === i ? (
              <input
                key={`label-input-${i}`}
                data-testid={`mapping-button-label-input-${i}`}
                className="mapping-marker-label"
                style={{
                  left: b.x * box.width,
                  top: b.y * box.height + 20 * controlScale,
                  width: Math.max(36, b.label.length * 12 + 8),
                  border: '1px solid var(--brand)',
                  pointerEvents: 'auto',
                }}
                autoFocus
                maxLength={24}
                value={b.label}
                onChange={(e) => updateButton(i, { label: e.target.value })}
                onBlur={() => setEditingLabel(null)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
                }}
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
              />
            ) : (
              <span
                key={`label-${i}`}
                data-testid={`mapping-button-label-${i}`}
                className="mapping-marker-label"
                style={{
                  left: b.x * box.width,
                  top: b.y * box.height + 20 * controlScale,
                  pointerEvents: 'auto',
                  cursor: 'text',
                }}
                title={b.label}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setEditingLabel(i);
                }}
              >
                {b.label}
              </span>
            ),
          )
        : null}
      {camera ? (
        <CameraMappingControl
          x={camera.centerX * box.width}
          y={camera.centerY * box.height}
          editing={editing}
          selected={selection === 'camera'}
          keys={cameraKeys}
          sensitivity={camera.sensitivity}
          capturingDirection={capturingDir?.target === 'camera' ? capturingDir.dir : undefined}
          onSensitivity={(sensitivity) => update({ camera: { ...camera, sensitivity } })}
          onCapture={(dir) => {
            setCapturing(null);
            setCapturingDir({ target: 'camera', dir });
            setError('');
          }}
          onSelect={() => select('camera')}
          onPointerDown={(event) => startDrag(event, 'camera', camera.centerX, camera.centerY)}
          onPointerMove={dragMove}
          onPointerUp={endDrag}
          onLostPointerCapture={() => {
            dragRef.current = null;
          }}
        />
      ) : null}
      {editing && camera ? (
        editingCameraLabel ? (
          <input
            key="camera-label-input"
            data-testid="mapping-camera-label-input"
            aria-label="镜头名称"
            className="mapping-marker-label"
            style={{
              left: camera.centerX * box.width,
              top: camera.centerY * box.height + 32 * controlScale,
              width: Math.max(36, (camera.label ?? '镜头').length * 12 + 8),
              border: '1px solid var(--brand)',
              pointerEvents: 'auto',
            }}
            autoFocus
            maxLength={24}
            value={camera.label ?? '镜头'}
            onChange={(event) => update({ camera: { ...camera, label: event.target.value } })}
            onBlur={() => setEditingCameraLabel(false)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
            }}
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
          />
        ) : (
          <span
            data-testid="mapping-camera-label"
            className="mapping-marker-label"
            style={{
              left: camera.centerX * box.width,
              top: camera.centerY * box.height + 32 * controlScale,
              pointerEvents: 'auto',
              cursor: 'text',
            }}
            title={camera.label ?? '镜头'}
            onDoubleClick={(event) => {
              event.stopPropagation();
              setEditingCameraLabel(true);
            }}
          >
            {camera.label || '镜头'}
          </span>
        )
      ) : null}
    </div>
  );
}
