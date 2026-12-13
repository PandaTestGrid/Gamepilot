import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import {
  createRegion,
  moveRegion,
  resizeRegion,
  regionHit,
  handles,
  handlePoint,
  handleCursor,
  type Handle,
} from './region-geometry';
import {
  buttonNames,
  regionNames,
  type Box,
  type ButtonId,
  type Frame,
  type Point,
  type RegionId,
  type Settings,
} from './sdk';
import { regionColors } from './region-colors';
export function ScreenshotCanvas({
  frame,
  settings,
  selected,
  onRegion,
  tool = 'view',
  activeButton,
  onButton,
  selectedRegion,
  onSelectRegion,
  cancelEpoch = 0,
}: {
  frame: Frame | null;
  settings: Settings;
  selected: RegionId;
  tool?: 'view' | 'region' | 'button';
  /** 工具是「按钮」时，点一下画面就把这个按钮的位置记在点击处。 */
  activeButton?: ButtonId;
  onButton?: (id: ButtonId, point: Point) => void;
  onRegion: (box: Box, id?: RegionId) => void;
  selectedRegion?: RegionId | null;
  onSelectRegion?: (id: RegionId | null) => void;
  cancelEpoch?: number;
}): ReactNode {
  const overlaySelection = selectedRegion === undefined ? selected : selectedRegion;
  const [cursor, setCursor] = useState('default');
  const canvas = useRef<HTMLCanvasElement>(null),
    image = useRef<HTMLImageElement | null>(null);
  const [drag, setDrag] = useState<{
    frameId: string;
    tool: string;
    selected: RegionId;
    kind: 'create' | 'move' | 'resize';
    initial?: Box;
    handle?: Handle;
    cancelEpoch: number;
    start: { x: number; y: number };
    end: { x: number; y: number };
  } | null>(null);
  const rectangle = (): Box => {
    const element = canvas.current!;
    const source = image.current;
    if (!source) return { x: 0, y: 0, width: element.width, height: element.height };
    const scale = Math.min(element.width / source.naturalWidth, element.height / source.naturalHeight);
    const width = source.naturalWidth * scale,
      height = source.naturalHeight * scale;
    return { x: (element.width - width) / 2, y: (element.height - height) / 2, width, height };
  };
  function dragBox(value: NonNullable<typeof drag>): Box {
    if (value.kind === 'move')
      return moveRegion(value.initial!, { x: value.end.x - value.start.x, y: value.end.y - value.start.y });
    if (value.kind === 'resize')
      return resizeRegion(value.initial!, value.handle!, value.end, {
        x: 1 / (frame?.width ?? 1),
        y: 1 / (frame?.height ?? 1),
      });
    return createRegion(value.start, value.end);
  }
  function surface() {
    const element = canvas.current!;
    const bounds = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const pixels = (value: string) => Number.parseFloat(value) || 0;
    const left = pixels(style.borderLeftWidth) + pixels(style.paddingLeft);
    const top = pixels(style.borderTopWidth) + pixels(style.paddingTop);
    return {
      left: bounds.left + left,
      top: bounds.top + top,
      width: Math.max(0, bounds.width - left - pixels(style.borderRightWidth) - pixels(style.paddingRight)),
      height: Math.max(
        0,
        bounds.height - top - pixels(style.borderBottomWidth) - pixels(style.paddingBottom),
      ),
    };
  }
  function draw(): void {
    const element = canvas.current;
    if (!element) return;
    const bounds = surface(),
      ratio = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(bounds.width * ratio));
    const height = Math.max(1, Math.round(bounds.height * ratio));
    if (element.width !== width) element.width = width;
    if (element.height !== height) element.height = height;
    const ctx = element.getContext('2d');
    if (!ctx) return;
    const rect = rectangle();
    ctx.clearRect(0, 0, element.width, element.height);
    if (image.current) ctx.drawImage(image.current, rect.x, rect.y, rect.width, rect.height);
    const theme = getComputedStyle(element),
      fg = theme.getPropertyValue('--fg').trim() || theme.color;
    ctx.font = `${(Number.parseFloat(theme.fontSize) || 11) * ratio}px ${theme.fontFamily}`;
    ctx.lineWidth = ratio;
    if (frame && image.current)
      for (const detection of frame.detections ?? []) {
        const box = detection.box,
          x = rect.x + (box.x / frame.width) * rect.width,
          y = rect.y + (box.y / frame.height) * rect.height;
        const color = detection.regionId ? regionColors[detection.regionId] : fg;
        ctx.strokeStyle = color;
        ctx.strokeRect(
          x,
          y,
          (box.width / frame.width) * rect.width,
          (box.height / frame.height) * rect.height,
        );
        ctx.fillStyle = color;
        ctx.fillText(detection.label, x, Math.max(12 * ratio, y - 3 * ratio));
      }
    const boxes = {
      ...settings.regions,
      ...(drag && drag.tool === tool && drag.cancelEpoch === cancelEpoch && drag.frameId === frame?.frameId
        ? { [drag.selected]: dragBox(drag) }
        : {}),
    };
    for (const [id, box] of Object.entries(boxes)) {
      const color = regionColors[id as RegionId];
      ctx.strokeStyle = color;
      ctx.lineWidth = (id === overlaySelection ? 2 : 1) * ratio;
      ctx.strokeRect(
        rect.x + box.x * rect.width,
        rect.y + box.y * rect.height,
        box.width * rect.width,
        box.height * rect.height,
      );
      if (id === overlaySelection)
        for (const handle of handles) {
          const at = handlePoint(box, handle);
          ctx.strokeRect(
            rect.x + at.x * rect.width - 3 * ratio,
            rect.y + at.y * rect.height - 3 * ratio,
            6 * ratio,
            6 * ratio,
          );
        }
      ctx.fillStyle = color;
      ctx.fillText(
        regionNames[id as RegionId],
        rect.x + box.x * rect.width + 3 * ratio,
        Math.max(12 * ratio, rect.y + box.y * rect.height - 3 * ratio),
      );
    }
    // 「出牌」「不出」按钮的位置：十字准星 + 名字
    for (const id of ['play', 'pass'] as const) {
      const spot = settings.buttons?.[id];
      if (!spot) continue;
      const cx = rect.x + spot.x * rect.width,
        cy = rect.y + spot.y * rect.height,
        arm = 9 * ratio;
      const active = tool === 'button' && activeButton === id;
      ctx.strokeStyle = '#ffd166';
      ctx.fillStyle = '#ffd166';
      ctx.lineWidth = (active ? 2 : 1.5) * ratio;
      ctx.beginPath();
      ctx.arc(cx, cy, arm * 0.6, 0, Math.PI * 2);
      ctx.moveTo(cx - arm, cy);
      ctx.lineTo(cx + arm, cy);
      ctx.moveTo(cx, cy - arm);
      ctx.lineTo(cx, cy + arm);
      ctx.stroke();
      ctx.lineWidth = ratio;
      ctx.fillText(buttonNames[id], cx + arm + 3 * ratio, cy - 3 * ratio);
    }
  }
  const drawRef = useRef(draw);
  useEffect(() => {
    drawRef.current = draw;
  });
  useEffect(() => {
    let active = true;
    image.current = null;
    if (frame) {
      const source = new Image();
      source.onload = () => {
        if (active) {
          image.current = source;
          drawRef.current();
        }
      };
      source.src = frame.imageBase64.startsWith('data:image/')
        ? frame.imageBase64
        : `data:image/jpeg;base64,${frame.imageBase64}`;
    } else draw();
    return () => {
      active = false;
    };
    // Draw uses current render settings; image lifecycle must follow only source frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame?.frameId, frame?.imageBase64, frame?.width, frame?.height]);
  useEffect(() => {
    drawRef.current();
  });
  useEffect(() => {
    const observer = new ResizeObserver(() => drawRef.current());
    if (canvas.current) observer.observe(canvas.current);
    return () => observer.disconnect();
  }, [frame?.frameId]);
  function point(event: PointerEvent<HTMLCanvasElement>, clamped = false) {
    const element = canvas.current!,
      bounds = surface(),
      rect = rectangle();
    if (!bounds.width || !bounds.height) return null;
    const x = ((event.clientX - bounds.left) * element.width) / bounds.width,
      y = ((event.clientY - bounds.top) * element.height) / bounds.height;
    if (!clamped && (x < rect.x || y < rect.y || x > rect.x + rect.width || y > rect.y + rect.height))
      return null;
    return {
      x: Math.max(0, Math.min(1, (x - rect.x) / rect.width)),
      y: Math.max(0, Math.min(1, (y - rect.y) / rect.height)),
    };
  }
  return (
    <canvas
      key={frame?.frameId ?? 'empty'}
      ref={canvas}
      aria-label="游戏截图及识别区域"
      style={{
        // Letterbox the screenshot in draw(), not the canvas bitmap a second time in CSS.
        objectFit: 'fill',
        touchAction: tool === 'view' && !Object.keys(settings.regions).length ? 'auto' : 'none',
        cursor: tool === 'view' ? cursor : 'crosshair',
      }}
      onPointerDown={(event) => {
        if (event.button > 0 || !image.current || !frame) return;
        const start = point(event);
        if (!start) return;
        if (tool === 'button') {
          if (activeButton) onButton?.(activeButton, start);
          return;
        }
        const rect = rectangle(),
          ratio = window.devicePixelRatio || 1;
        const hit =
          tool !== 'view'
            ? null
            : regionHit(settings.regions, overlaySelection, start, {
                x: (6 * ratio) / rect.width,
                y: (6 * ratio) / rect.height,
              });
        if (!hit && tool === 'view') {
          onSelectRegion?.(null);
          return;
        }
        const id = hit?.id ?? selected;
        onSelectRegion?.(id);
        event.currentTarget.setPointerCapture(event.pointerId);
        setDrag({
          frameId: frame.frameId,
          tool,
          selected: id,
          start,
          end: start,
          cancelEpoch,
          kind: hit ? (hit.handle ? 'resize' : 'move') : 'create',
          initial: hit ? settings.regions[hit.id] : undefined,
          handle: hit?.handle ?? undefined,
        });
      }}
      onPointerMove={(event) => {
        const end = point(event, !!drag);
        if (!end) return;
        if (drag && drag.tool === tool && drag.cancelEpoch === cancelEpoch) {
          setDrag({ ...drag, end });
          return;
        }
        if (tool === 'view') {
          const rect = rectangle(),
            ratio = window.devicePixelRatio || 1;
          const hit = regionHit(settings.regions, overlaySelection, end, {
            x: (6 * ratio) / rect.width,
            y: (6 * ratio) / rect.height,
          });
          setCursor(hit ? handleCursor(hit.handle) : 'default');
        }
      }}
      onPointerUp={(event) => {
        if (
          drag &&
          drag.tool === tool &&
          drag.cancelEpoch === cancelEpoch &&
          image.current &&
          frame &&
          drag.frameId === frame.frameId
        ) {
          const end = point(event, true);
          const box = dragBox(end ? { ...drag, end } : drag);
          if (box.width > 0 && box.height > 0) {
            if (
              !drag.initial ||
              Object.keys(box).some(
                (key) => Math.abs(box[key as keyof Box] - drag.initial![key as keyof Box]) > 1e-9,
              )
            )
              onRegion(box, drag.selected);
          }
        }
        setDrag(null);
      }}
      onLostPointerCapture={() => setDrag(null)}
      onPointerCancel={() => setDrag(null)}
    />
  );
}
