import { describe, expect, it } from 'vitest';
import {
  FILES,
  RANKS,
  calibrationFromCorners,
  cellCenter,
  parseCalibration,
  squareCenter,
  squareToCell,
} from './device-calibration';

describe('设备画面棋盘标定', () => {
  it('由左上、右下交叉点算出格距', () => {
    const calibration = calibrationFromCorners({ x: 100, y: 200 }, { x: 420, y: 740 }, false);
    expect(calibration).toEqual({ x0: 100, y0: 200, dx: 40, dy: 60, redOnTop: false });
    expect(cellCenter(calibration, FILES - 1, RANKS - 1)).toEqual({ x: 420, y: 740 });
  });

  it('两点顺序反了或距离过小就拒绝', () => {
    expect(() => calibrationFromCorners({ x: 400, y: 700 }, { x: 100, y: 200 }, false)).toThrow();
    expect(() => calibrationFromCorners({ x: 0, y: 0 }, { x: 8, y: 9 }, false)).toThrow();
  });

  it('红在上（整盘旋转 180°）时 a9 在右下', () => {
    expect(squareToCell(0, false)).toEqual({ col: 0, row: 0 });
    expect(squareToCell(0, true)).toEqual({ col: 8, row: 9 });
    const calibration = calibrationFromCorners({ x: 10, y: 10 }, { x: 330, y: 550 }, true);
    expect(squareCenter(calibration, 0)).toEqual({ x: 330, y: 550 });
    expect(squareCenter(calibration, 89)).toEqual({ x: 10, y: 10 });
  });

  it('存档字段不合法就当没有标定', () => {
    expect(parseCalibration(null)).toBeNull();
    expect(parseCalibration({ x0: 1, y0: 1, dx: 2, dy: 40 })).toBeNull();
    expect(parseCalibration({ x0: 1, y0: 'a', dx: 40, dy: 40 })).toBeNull();
    expect(parseCalibration({ x0: 5, y0: 6, dx: 40, dy: 41, redOnTop: true })).toEqual({
      x0: 5,
      y0: 6,
      dx: 40,
      dy: 41,
      redOnTop: true,
    });
  });
});
