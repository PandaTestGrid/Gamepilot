import { describe, expect, it } from 'vitest';
import { expandMetric } from './series-expand';
import type { PerfChartSeries, PerfMetric } from './types';

const metric = (over: Partial<PerfMetric>): PerfMetric => ({
  key: 'cpu_core', label: 'CPU Core Usage', unit: '%', group: 'CPU Core Usage', csvColumn: '', chart: 'series', default: false, ...over,
});
const line = (key: string): PerfChartSeries => ({ key, label: key, points: [[0, 1]] });

describe('expandMetric', () => {
  it('keeps a plain metric as one labelled series', () => {
    const [only] = expandMetric(metric({ key: 'fps', label: 'FPS', unit: '', dynamic: false }), { fps: line('fps') });
    expect(only?.label).toBe('FPS');
    expect(only?.points).toEqual([[0, 1]]);
  });

  it('expands an aggregate into per-core series sorted by core number', () => {
    const series = {
      'cpu_core:CPU Core Usage:Core 10': line('cpu_core:CPU Core Usage:Core 10'),
      'cpu_core:CPU Core Usage:Core 2': line('cpu_core:CPU Core Usage:Core 2'),
      'cpu_core:CPU Core Usage:Core 0': line('cpu_core:CPU Core Usage:Core 0'),
      'cpu_freq:CPU Core Frequency:Core 0': line('cpu_freq:CPU Core Frequency:Core 0'),
    };
    const expanded = expandMetric(metric({ dynamic: true }), series);
    expect(expanded.map((item) => item.label)).toEqual(['Core 0', 'Core 2', 'Core 10']);
    expect(expanded.every((item) => item.unit === '%')).toBe(true);
  });

  it('is empty until the first per-core sample arrives', () => {
    expect(expandMetric(metric({ dynamic: true }), {})).toEqual([]);
  });
});
