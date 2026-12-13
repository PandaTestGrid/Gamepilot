import { regionNames, type Settings, type RegionId, type Box, type ButtonPoints, type Point } from './sdk';
import { defaultSeatRegions, validSeatRegions } from './seat-regions';
import { sanitizeRecognizer } from './recognizer-settings';

/** 清洗保存的设置：只认识别区域、出牌/不出按钮、座位绑定和识别设置；旧版本留下的模板、模板组、匹配阈值直接忽略。 */
export function sanitizeSettings(value: unknown): Settings | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<Settings>;
  const regions: Settings['regions'] = {};
  if (raw.regions && typeof raw.regions === 'object')
    for (const [id, box] of Object.entries(raw.regions)) {
      if (
        !Object.hasOwn(regionNames, id) ||
        !box ||
        !['x', 'y', 'width', 'height'].every(
          (key) => typeof box[key as keyof Box] === 'number' && Number.isFinite(box[key as keyof Box]),
        )
      )
        continue;
      if (
        box.x < 0 ||
        box.y < 0 ||
        box.width <= 0 ||
        box.height <= 0 ||
        box.x + box.width > 1 ||
        box.y + box.height > 1
      )
        continue;
      regions[id as RegionId] = { x: box.x, y: box.y, width: box.width, height: box.height };
    }
  const buttons: ButtonPoints = {};
  if (raw.buttons && typeof raw.buttons === 'object') {
    for (const id of ['play', 'pass'] as const) {
      const point = (raw.buttons as Record<string, unknown>)[id] as Partial<Point> | undefined;
      if (
        point &&
        typeof point.x === 'number' &&
        typeof point.y === 'number' &&
        Number.isFinite(point.x) &&
        Number.isFinite(point.y) &&
        point.x >= 0 &&
        point.x <= 1 &&
        point.y >= 0 &&
        point.y <= 1
      )
        buttons[id] = { x: point.x, y: point.y };
    }
  }
  const recognizer = sanitizeRecognizer(raw.recognizer);
  return {
    regions,
    ...(Object.keys(buttons).length ? { buttons } : {}),
    ...(recognizer ? { recognizer } : {}),
    seatRegions: validSeatRegions(raw.seatRegions) ? { ...raw.seatRegions } : defaultSeatRegions(),
  };
}
