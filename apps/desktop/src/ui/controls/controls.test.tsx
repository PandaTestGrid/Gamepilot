import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Button, Input, Select, Textarea } from './index';

it('renders the standard button with native props, ref and a safe non-submit default', () => {
  const ref = createRef<HTMLButtonElement>();
  const click = vi.fn();
  render(
    <Button ref={ref} onClick={click} title="Run detection" className="custom" aria-pressed={false}>
      Detect
    </Button>,
  );
  const button = screen.getByRole('button', { name: 'Detect' });
  expect(button).toHaveAttribute('type', 'button');
  expect(button).toHaveClass('gp-button', 'custom');
  expect(button).not.toHaveClass('gp-button--ghost');
  expect(button).toHaveAttribute('aria-pressed', 'false');
  expect(ref.current).toBe(button);
  fireEvent.click(button);
  expect(click).toHaveBeenCalledOnce();
});

it('supports the host ghost appearance, active state, explicit type and disabled interaction', () => {
  const click = vi.fn();
  render(<Button variant="ghost" active disabled type="submit" onClick={click} aria-label="Action" />);
  const button = screen.getByRole('button', { name: 'Action' });
  expect(button).toHaveClass('gp-button', 'gp-button--ghost', 'gp-button--active');
  expect(button).toHaveClass('bg-active', 'text-fg', 'h-5', 'px-1.5', 'text-badge', 'hover:bg-transparent', 'hover:text-dim');
  expect(button).toHaveAttribute('type', 'submit');
  expect(button).not.toHaveAttribute('variant');
  expect(button).not.toHaveAttribute('active');
  expect(button).toBeDisabled();
  fireEvent.click(button);
  expect(click).not.toHaveBeenCalled();
});

it('forwards input attributes, controlled values, callbacks and the native ref', () => {
  const ref = createRef<HTMLInputElement>();
  const change = vi.fn();
  const { rerender } = render(
    <Input
      ref={ref}
      aria-label="Confidence"
      type="number"
      min={0}
      max={1}
      step={0.1}
      value={0.5}
      onChange={change}
      className="wide"
    />,
  );
  const input = screen.getByRole('spinbutton', { name: 'Confidence' });
  expect(input).toHaveClass('gp-input', 'wide', 'h-6', 'border-line', 'bg-canvas', 'px-1.5', 'text-badge', 'focus:border-brand', 'disabled:opacity-40');
  expect(input).toHaveAttribute('step', '0.1');
  expect(input).toHaveValue(0.5);
  expect(ref.current).toBe(input);
  fireEvent.change(input, { target: { value: '0.7' } });
  expect(change).toHaveBeenCalledOnce();
  rerender(<Input aria-label="Confidence" type="number" value={0.7} onChange={change} disabled />);
  expect(input).toHaveValue(0.7);
  expect(input).toBeDisabled();
});

it('forwards native select children, change events and ref without an extra wrapper', () => {
  const ref = createRef<HTMLSelectElement>();
  const change = vi.fn();
  render(
    <Select ref={ref} aria-label="Model" defaultValue="a" onChange={change} name="model" className="wide">
      <option value="a">Cards A</option>
      <option value="b">Cards B</option>
    </Select>,
  );
  const select = screen.getByRole('combobox', { name: 'Model' });
  expect(select).toHaveClass('gp-select', 'wide', 'h-6', 'border-line', 'bg-canvas', 'px-1.5', 'text-badge', 'focus:border-brand', 'disabled:opacity-40');
  expect(select).toHaveValue('a');
  expect(ref.current).toBe(select);
  fireEvent.change(select, { target: { value: 'b' } });
  expect(change).toHaveBeenCalledOnce();
  expect(select).toHaveValue('b');
  expect(screen.getAllByRole('option')).toHaveLength(2);
});

it('forwards textarea native attributes, default content, changes, disabled state and ref', () => {
  const ref = createRef<HTMLTextAreaElement>();
  const change = vi.fn();
  const { rerender } = render(
    <Textarea ref={ref} aria-label="Cards" rows={3} defaultValue="A K" onChange={change} className="wide" />,
  );
  const textarea = screen.getByRole('textbox', { name: 'Cards' });
  expect(textarea).toHaveClass('gp-textarea', 'wide');
  expect(textarea).toHaveValue('A K');
  expect(textarea).toHaveAttribute('rows', '3');
  expect(ref.current).toBe(textarea);
  fireEvent.change(textarea, { target: { value: 'Q J' } });
  expect(change).toHaveBeenCalledOnce();
  rerender(<Textarea aria-label="Cards" disabled />);
  expect(textarea).toBeDisabled();
});
