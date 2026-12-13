import { describe, expect, it } from 'vitest';
import { matchPerfDevice } from './target-match';
import type { PerfDevice } from './types';

const device = (over: Partial<PerfDevice>): PerfDevice => ({
  id: 'x', platform: 'android', name: 'x', model: 'x', brand: '', wifi: false, ...over,
});
const devices = [
  device({ id: 'R5GL50J3P9J', model: 'SM-S9480', name: 'SM-S9480', wifi: true, aliases: ['10.180.164.103:5555'] }),
  device({ id: 'R5CW13GQ7YR', model: 'SM-S9180', name: 'SM-S9180', wifi: true }),
  device({ id: '00008150-001478860AF3401C', platform: 'ios', model: 'iPhone18,3', name: 'iPhone18,3' }),
];

describe('matchPerfDevice', () => {
  it('matches the wireless adb serial through the component alias', () => {
    expect(matchPerfDevice(devices, 'android:10.180.164.103:5555')?.id).toBe('R5GL50J3P9J');
  });

  it('matches a USB serial and an iOS udid directly', () => {
    expect(matchPerfDevice(devices, 'android:R5CW13GQ7YR')?.id).toBe('R5CW13GQ7YR');
    expect(matchPerfDevice(devices, 'ios:00008150001478860af3401c')?.id).toBe('00008150-001478860AF3401C');
  });

  it('falls back to a unique model name when the component has no alias', () => {
    expect(matchPerfDevice(devices, 'android:10.180.167.46:5555', 'SM S9180')?.id).toBe('R5CW13GQ7YR');
    expect(matchPerfDevice(devices, 'android:10.0.0.9:5555', 'Pixel')).toBeNull();
  });

  it('picks the USB or wireless entry of the same phone by the screen connection', () => {
    const both = [
      device({ id: 'R5GL50J3P9J', wifi: false, aliases: ['10.0.0.2:5555'] }),
      device({ id: 'R5GL50J3P9J', wifi: true, aliases: ['10.0.0.2:5555'] }),
    ];
    expect(matchPerfDevice(both, 'android:10.0.0.2:5555')?.wifi).toBe(true);
    expect(matchPerfDevice(both, 'android:R5GL50J3P9J')?.wifi).toBe(false);
    expect(matchPerfDevice(both, 'android:127.0.0.1:5555', 'x')).toBeNull();
  });

  it('refuses ambiguous model fallbacks', () => {
    const twins = [device({ id: 'A', model: 'SM-S9180' }), device({ id: 'B', model: 'SM-S9180' })];
    expect(matchPerfDevice(twins, 'android:10.0.0.1:5555', 'SM S9180')).toBeNull();
  });
});
