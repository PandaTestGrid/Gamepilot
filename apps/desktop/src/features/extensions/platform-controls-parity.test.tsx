import { readFileSync } from 'node:fs';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GhostButton } from '@/layout/shell/PanelShell';
import { DouzeroApp } from '@/features/douzero-extension/DouzeroApp';
import type { ExtensionSdk } from '@/features/douzero-extension/sdk';

let notify: Parameters<ExtensionSdk['onContextChanged']>[0];
let sdk: ExtensionSdk;
const invoke = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  sdk = {
    context: { device: { id: 'host', name: 'Current phone' } },
    invoke,
    onContextChanged: (listener) => {
      notify = listener;
      return vi.fn();
    },
  };
  invoke.mockImplementation((method: string) =>
    Promise.resolve(method === 'storage.get' ? { value: null } : {}),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('actual host and native extension control parity', () => {
  it('uses exact host GhostButton classes for enabled and disabled extension actions', async () => {
    render(
      <>
        <GhostButton label="host-enabled">Host enabled</GhostButton>
        <GhostButton label="host-disabled" disabled>
          Host disabled
        </GhostButton>
        <DouzeroApp sdk={sdk} />
      </>,
    );
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
    const enabled = screen.getByRole('button', { name: '校准' });
    expect(enabled).not.toBeDisabled();
    expect(enabled.className).toBe(screen.getByRole('button', { name: 'host-enabled' }).className);
    act(() => notify({ device: null }));
    const disabled = screen.getByRole('button', { name: '校准' });
    expect(disabled).toBeDisabled();
    expect(disabled.className).toBe(screen.getByRole('button', { name: 'host-disabled' }).className);
    expect(
      invoke.mock.calls.some((call) =>
        ['vision.devices', 'vision.capture', 'vision.detect', 'model.infer'].includes(String(call[0])),
      ),
    ).toBe(false);
  });

  it('extension CSS may arrange controls but cannot repaint or resize their shared base', () => {
    const css = readFileSync('src/features/douzero-extension/assistant.css', 'utf8');
    expect(css).not.toMatch(/\.gp-|--gp-/);
    const paint =
      /^(?:font(?:-.+)?|line-height|height|color|background(?:-.+)?|border(?:-.+)?|padding(?:-.+)?|border-radius)$/;
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = match[1]!.trim();
      if (!/(?:\bbutton\b|\binput\b|\bselect\b|\btextarea\b)/.test(selector)) continue;
      const declarations = match[2]!
        .split(';')
        .map((value) => value.trim())
        .filter(Boolean);
      for (const declaration of declarations) {
        const property = declaration.split(':')[0]!.trim();
        expect(paint.test(property), `${selector} overrides platform control ${property}`).toBe(false);
      }
    }
  });
});
