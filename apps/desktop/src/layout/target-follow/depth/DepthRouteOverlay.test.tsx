import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { DepthRouteOverlay } from './DepthRouteOverlay';
it('shows actual safe cells even when no connected route exists', () => {
  const view = render(<DepthRouteOverlay width={100} height={50} route={{ status: 'no_path', reason: '', points: [], groundMesh: 'M0,1L.5,.2', grid: { width: 2, height: 1, safe: new Uint8Array([1, 0]) } }} />);
  expect(screen.getByLabelText('深度透视地面网格')).toHaveAttribute('d', 'M0,1L.5,.2');
  expect(view.container.querySelector('polyline')).toBeNull();
});
it('shows a distinct self-occupancy connector outside the safe ribbon clip', () => {
  render(<DepthRouteOverlay width={100} height={50} route={{ status: 'ok', reason: '', points: [[.5, .9], [.5, .3]], startConnector: [[.5, .9], [.51, .87]], grid: { width: 2, height: 1, safe: new Uint8Array([1, 1]) } }} />);
  const connector = screen.getByLabelText('自身占位起点连接');
  expect(connector).toHaveAttribute('stroke-dasharray', '3 4');
  expect(connector).not.toHaveAttribute('clip-path');
});
it('draws the route above the shared planning grid', () => {
  const view = render(<DepthRouteOverlay width={100} height={50} route={{ status: 'ok', reason: '', points: [[.5, .9], [.5, .3]], groundMesh: 'M0,1L.5,.2', grid: { width: 2, height: 1, safe: new Uint8Array([1, 1]) } }} />);
  expect(screen.getByLabelText('透视渐淡路线带')).toHaveAttribute('clip-path');
  expect(view.container.querySelector('linearGradient stop:last-child')).toHaveAttribute('stop-opacity', '0');
  expect(view.container.querySelector('polyline')).toBeNull();
  // Painted bottom-up: the cells the planner may use, then its perspective grid, then the route.
  const order = [...(view.container.querySelector('svg')?.children ?? [])].map(node => node.getAttribute('aria-label') ?? node.tagName);
  expect(order.indexOf('可走区域')).toBeGreaterThanOrEqual(0);                        // present, not vacuously first
  expect(order.indexOf('可走区域')).toBeLessThan(order.indexOf('深度透视地面网格'));
  expect(order.indexOf('深度透视地面网格')).toBeLessThan(order.indexOf('透视渐淡路线带'));
});
it('paints the cells the planner may use, and only those', () => {
  render(<DepthRouteOverlay width={100} height={50} route={{ status: 'no_path', reason: '', points: [], grid: { width: 2, height: 1, safe: new Uint8Array([1, 0]) } }} />);
  const area = screen.getByLabelText('可走区域');
  expect(area).toHaveAttribute('d', 'M0,0h50v50h-50Z');            // the left cell only; the blocked right cell is not painted
  expect(area).toHaveAttribute('fill-opacity', '.22');
});
it('paints the walkable area even when there is no route at all', () => {
  render(<DepthRouteOverlay width={100} height={50} route={{ status: 'blocked', reason: '未找到可通行的起点', points: [], grid: { width: 2, height: 1, safe: new Uint8Array([1, 1]) } }} />);
  expect(screen.getByLabelText('可走区域')).toBeInTheDocument();
});
it('paints nothing for the area when every cell is blocked or the grid is missing', () => {
  const blocked = render(<DepthRouteOverlay width={100} height={50} route={{ status: 'no_path', reason: '', points: [], grid: { width: 2, height: 1, safe: new Uint8Array([0, 0]) } }} />);
  expect(screen.queryByLabelText('可走区域')).not.toBeInTheDocument();
  blocked.unmount();
  render(<DepthRouteOverlay width={100} height={50} route={{ status: 'ok', reason: '', points: [[.5, .9], [.5, .3]] }} />);
  expect(screen.queryByLabelText('可走区域')).not.toBeInTheDocument();
});
