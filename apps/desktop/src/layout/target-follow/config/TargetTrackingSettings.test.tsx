import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { TargetTrackingSettings } from './TargetTrackingSettings';

it('edits each bounded threshold while preserving the other value', () => {
  const onChange = vi.fn();
  render(<TargetTrackingSettings minScore={.8} ambiguityMargin={.05} onChange={onChange} />);
  const confidence = screen.getByRole('spinbutton', { name: '最低匹配分数' });
  const margin = screen.getByRole('spinbutton', { name: '相似候选分差' });
  expect(confidence).toHaveAttribute('min', '0.5');
  expect(confidence).toHaveAttribute('max', '1');
  expect(confidence).toHaveAttribute('step', '0.01');
  expect(margin).toHaveAttribute('min', '0');
  expect(margin).toHaveAttribute('max', '1');
  expect(margin).toHaveAttribute('step', '0.01');
  fireEvent.change(confidence, { target: { value: '.87' } });
  expect(onChange).toHaveBeenLastCalledWith({ minScore: .87, ambiguityMargin: .05 });
  fireEvent.change(margin, { target: { value: '.12' } });
  expect(onChange).toHaveBeenLastCalledWith({ minScore: .8, ambiguityMargin: .12 });
  onChange.mockClear();
  for (const value of ['', '.49', '1.01']) fireEvent.change(confidence, { target: { value } });
  for (const value of ['', '-.01', '1.01']) fireEvent.change(margin, { target: { value } });
  expect(onChange).not.toHaveBeenCalled();
});

it('disables threshold edits', () => {
  const onChange = vi.fn();
  render(<TargetTrackingSettings minScore={.8} ambiguityMargin={.05} onChange={onChange} disabled />);
  screen.getAllByRole('spinbutton').forEach(input => {
    expect(input).toBeDisabled();
    fireEvent.change(input, { target: { value: '.9' } });
  });
  expect(onChange).not.toHaveBeenCalled();
});

it('shows scores against current settings rather than old observation thresholds', () => {
  render(<TargetTrackingSettings minScore={.85} ambiguityMargin={.1} onChange={vi.fn()} observation={{ found: false, score: .92, secondScore: .89, scoreGap: .03, minScore: .8, ambiguityMargin: .05, reason: 'ambiguous' }} />);
  expect(screen.getByLabelText('匹配分数与当前阈值')).toHaveTextContent('分数 0.92 / 0.85');
  expect(screen.getByLabelText('候选分差与当前阈值')).toHaveTextContent('分差 0.03 / 0.10');
  expect(screen.getByText('相似候选分差不足')).toBeInTheDocument();
});

it('handles missing metrics and unknown reasons without leaking engine text', () => {
  render(<TargetTrackingSettings minScore={.8} ambiguityMargin={0} onChange={vi.fn()} observation={{ found: false, reason: 'unknown_internal_reason' }} />);
  expect(screen.getByLabelText('匹配分数与当前阈值')).toHaveTextContent('分数 — / 0.80');
  expect(screen.getByText('未确认目标')).toBeInTheDocument();
  expect(screen.queryByText('unknown_internal_reason')).not.toBeInTheDocument();
});
