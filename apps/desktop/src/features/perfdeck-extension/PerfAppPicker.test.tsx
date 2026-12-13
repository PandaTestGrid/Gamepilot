import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PerfAppPicker } from './PerfAppPicker';

const apps = [
  { id: 'com.android.settings', name: '设置' },
  { id: 'com.example.game', name: 'Game' },
];

describe('PerfAppPicker', () => {
  it('shows name with package, filters by either, and picks a row', () => {
    const onApp = vi.fn();
    render(<PerfAppPicker apps={apps} appId="" disabled={false} onApp={onApp} />);
    const field = screen.getByRole('combobox', { name: '应用包名' });
    fireEvent.focus(field);
    expect(screen.getByText('设置')).toBeInTheDocument();
    expect(screen.getByText('com.android.settings')).toBeInTheDocument();
    fireEvent.change(field, { target: { value: 'gam' } });
    expect(screen.queryByText('设置')).not.toBeInTheDocument();
    fireEvent.pointerDown(screen.getByRole('option', { name: /Game/ }));
    expect(onApp).toHaveBeenLastCalledWith('com.example.game');
  });

  it('keeps a typed package that is not in the list and supports the keyboard', () => {
    const onApp = vi.fn();
    render(<PerfAppPicker apps={apps} appId="" disabled={false} onApp={onApp} />);
    const field = screen.getByRole('combobox', { name: '应用包名' });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: 'com.custom.app' } });
    expect(onApp).toHaveBeenLastCalledWith('com.custom.app');
    fireEvent.change(field, { target: { value: 'set' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onApp).toHaveBeenLastCalledWith('com.android.settings');
  });

  it('shows the app name next to the selected package when closed', () => {
    render(<PerfAppPicker apps={apps} appId="com.example.game" disabled={false} onApp={vi.fn()} />);
    expect(screen.getByRole('combobox', { name: '应用包名' })).toHaveValue('Game · com.example.game');
  });
});
