import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ScreenGrid } from './screen-grid';
import { useDeviceStore } from '@/stores/device.store';
import { useUiStore } from '@/stores/ui.store';
vi.mock('./KeyboardJoystickOverlay', () => ({ KeyboardJoystickOverlay: () => <span data-testid="mapping-overlay" /> }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve({})) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));
afterEach(cleanup);
it.each(['grid', 'speaker', 'top', 'side'] as const)('shows key mapping on active multi-instance screen in %s layout', (layout) => {
  useDeviceStore.setState({ activeId: 'mock:1', devices: [
    { id: 'mock:1', name: 'A', kind: 'android', uri: 'android://test', fps: 30, status: 'connected', resolution: [720, 1280] },
    { id: 'mock:2', name: 'B', kind: 'android', uri: 'android://test', fps: 30, status: 'connected', resolution: [720, 1280] },
  ] });
  useUiStore.setState({ screenLayout: layout });
  render(<ScreenGrid onMeasure={() => undefined} />);
  const viewport = screen.getByTestId('grid-screen-mock:1');
  const portalHost = viewport.querySelector('[data-screen-portal-host="mock:1"]');
  expect(portalHost?.parentElement).toBe(viewport);
  expect(portalHost).toHaveClass('pointer-events-none', 'absolute', 'inset-0');
  expect(portalHost).toBeEmptyDOMElement();
  expect(screen.getAllByTestId('mapping-overlay')).toHaveLength(1);
  expect(within(screen.getByTestId('grid-tile-mock:1')).getByTestId('mapping-overlay')).toBeInTheDocument();
  fireEvent.click(screen.getByTestId(layout === 'grid' ? 'grid-head-mock:2' : 'mini-tile-mock:2'));
  expect(within(screen.getByTestId('grid-tile-mock:2')).getByTestId('mapping-overlay')).toBeInTheDocument();
});
