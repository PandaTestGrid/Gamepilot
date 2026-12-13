import { StrictMode, useCallback } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createScreenPortalHostRegistry,
  useScreenPortalHost,
  useScreenPortalHostRef,
} from './screen-portal-host';

function measurable(element: HTMLDivElement, width = 320, height = 640): HTMLDivElement {
  vi.spyOn(element, 'getBoundingClientRect').mockImplementation(() => ({
    width, height, x: 0, y: 0, top: 0, left: 0, bottom: height, right: width, toJSON: () => ({}),
  }));
  vi.spyOn(element, 'getClientRects').mockImplementation(() => [element.getBoundingClientRect()] as unknown as DOMRectList);
  return element;
}

function host(width = 320, height = 640, doc = document): HTMLDivElement {
  const element = measurable(doc.createElement('div'), width, height);
  doc.body.append(element);
  return element;
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('screen portal host registry', () => {
  it('keys hosts by device and cleans up only the exact registration', () => {
    const registry = createScreenPortalHostRegistry();
    const first = host();
    const second = host();
    const removeFirst = registry.register('a', first);
    const removeSecond = registry.register('a', second);
    const removeOther = registry.register('b', first);
    expect(registry.getHost('a')).toBe(second);
    expect(registry.getHost('b')).toBe(first);
    removeFirst();
    removeFirst();
    expect(registry.getHost('a')).toBe(second);
    removeSecond();
    expect(registry.getHost('a')).toBeNull();
    expect(registry.getHost('b')).toBe(first);
    removeOther();
  });

  it('handles overlapping registrations of the same element', () => {
    const registry = createScreenPortalHostRegistry();
    const element = host();
    const oldCleanup = registry.register('a', element);
    const newCleanup = registry.register('a', element);
    oldCleanup();
    expect(registry.getHost('a')).toBe(element);
    newCleanup();
    expect(registry.getHost('a')).toBeNull();
  });

  it('never chooses detached or zero-size hosts', () => {
    const registry = createScreenPortalHostRegistry();
    const visible = host();
    const cleanups = [
      registry.register('a', visible),
      registry.register('a', host(0, 640)),
      registry.register('a', host(320, 0)),
      registry.register('a', measurable(document.createElement('div'))),
    ];
    expect(registry.getHost('a')).toBe(visible);
    cleanups.forEach((dispose) => dispose());
  });

  it('switches away from hidden ancestors and back when they become visible', async () => {
    const registry = createScreenPortalHostRegistry();
    const first = host();
    const wrapper = document.createElement('div');
    document.body.append(wrapper);
    const second = host();
    wrapper.append(second);
    const removeFirst = registry.register('a', first);
    const removeSecond = registry.register('a', second);
    expect(registry.getHost('a')).toBe(second);
    wrapper.hidden = true;
    await waitFor(() => expect(registry.getHost('a')).toBe(first));
    wrapper.hidden = false;
    await waitFor(() => expect(registry.getHost('a')).toBe(second));
    wrapper.style.visibility = 'hidden';
    await waitFor(() => expect(registry.getHost('a')).toBe(first));
    removeSecond();
    removeFirst();
  });

  it('uses the host window observers and responds to size changes', () => {
    const registry = createScreenPortalHostRegistry();
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    const doc = iframe.contentDocument!;
    const view = doc.defaultView!;
    let onResize: (() => void) | undefined;
    const disconnect = vi.fn();
    const Observer = vi.fn(function (callback: () => void) {
      onResize = callback;
      return { observe: vi.fn(), disconnect };
    });
    Object.defineProperty(view, 'ResizeObserver', { configurable: true, value: Observer });
    const element = host(320, 640, doc);
    const dispose = registry.register('a', element);
    expect(Observer).toHaveBeenCalledOnce();
    expect(registry.getHost('a')).toBe(element);
    measurable(element, 0, 0);
    onResize?.();
    expect(registry.getHost('a')).toBeNull();
    dispose();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('notifies only when the selected host changes and supports unsubscribe', () => {
    const registry = createScreenPortalHostRegistry();
    const listener = vi.fn();
    const unsubscribe = registry.subscribe(listener);
    const dispose = registry.register('a', host());
    expect(listener).toHaveBeenCalledOnce();
    const removeHidden = registry.register('a', host(0, 0));
    expect(listener).toHaveBeenCalledOnce();
    removeHidden();
    unsubscribe();
    dispose();
    expect(listener).toHaveBeenCalledOnce();
  });

  it('survives StrictMode effects, device replacement and unmount', () => {
    function Host({ deviceId }: { deviceId: string }) {
      const ref = useScreenPortalHostRef(deviceId);
      const measuredRef = useCallback((node: HTMLDivElement | null) => {
        if (node) measurable(node);
        ref(node);
      }, [ref]);
      return <div ref={measuredRef} />;
    }
    function Consumer({ deviceId }: { deviceId: string }) {
      const element = useScreenPortalHost(deviceId);
      return <span data-testid="destination">{element ? 'ready' : 'missing'}</span>;
    }
    function Example({ deviceId, mounted = true }: { deviceId: string; mounted?: boolean }) {
      return <StrictMode>{mounted && <Host deviceId={deviceId} />}<Consumer deviceId={deviceId} /></StrictMode>;
    }
    // Keep callback-ref identity stable, just as the production hook does.
    const { rerender } = render(<Example deviceId="strict-a" />);
    expect(screen.getByTestId('destination')).toHaveTextContent('ready');
    rerender(<Example deviceId="strict-b" />);
    expect(screen.getByTestId('destination')).toHaveTextContent('ready');
    act(() => rerender(<Example deviceId="strict-b" mounted={false} />));
    expect(screen.getByTestId('destination')).toHaveTextContent('missing');
  });
});
