import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PerfMetricTree } from './PerfMetricTree';
import type { PerfMetric } from './types';

const metrics: PerfMetric[] = [
  { key: 'fps', label: 'FPS', unit: '', group: 'FPS', csvColumn: 'Fps', chart: 'series', default: true },
  { key: 'cpu_usage', label: 'App CPU Usage', unit: '%', group: 'CPU Usage', csvColumn: 'App Cpu Usage(%)', chart: 'series', default: true },
];

describe('PerfMetricTree', () => {
  it('groups metrics and toggles the clicked key', () => {
    const onToggle = vi.fn();
    render(<PerfMetricTree metrics={metrics} selected={['fps']} disabled={false} onToggle={onToggle} />);
    expect(screen.getByText('CPU Usage')).toBeInTheDocument();
    expect(screen.getByText('App CPU Usage')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /FPS/ }));
    expect(onToggle).toHaveBeenCalledWith('fps');
  });

  it('disables toggles while the collector is busy', () => {
    render(<PerfMetricTree metrics={metrics} selected={['fps']} disabled onToggle={vi.fn()} />);
    expect(screen.getByRole('checkbox', { name: /FPS/ })).toBeDisabled();
  });
});
