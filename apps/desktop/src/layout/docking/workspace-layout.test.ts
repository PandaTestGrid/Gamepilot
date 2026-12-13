import { expect, it } from 'vitest';
import { sanitizeWorkspaceLayout } from './workspace-layout';
const ids = ['a', 'b', 'c'].map(id => ({ id, title: id }));
const leaf = (id: string, views: string[]) => ({ type: 'leaf', size: 100, data: { id, views, activeView: views[0] } });
const saved = () => ({ grid: { orientation: 'HORIZONTAL', width: 1200, height: 800, root: { type: 'branch', size: 1200, data: [leaf('one', ['a', 'b']), leaf('two', ['c'])] } }, panels: Object.fromEntries(ids.map(panel => [panel.id, { id: panel.id, title: 'old', contentComponent: 'workspace' }])), activeGroup: 'one' });
it('accepts merged and nested layouts and updates titles using trusted descriptors', () => {
  const layout = saved();
  layout.grid.root.data = [{ type: 'branch', size: 100, data: [leaf('one', ['a', 'b']), leaf('two', ['c'])] } as never];
  const result = sanitizeWorkspaceLayout(layout, ids);
  expect(result).not.toBeNull(); expect(result?.panels.a?.title).toBe('a');
});
it('migrates removed ids and never restores foreign components or component parameters', () => {
  expect(Object.keys(sanitizeWorkspaceLayout(saved(), ids.slice(0, 2))!.panels)).toEqual(['a', 'b']);
  const foreign = saved(); foreign.panels.a!.contentComponent = 'malicious';
  expect(sanitizeWorkspaceLayout(foreign, ids)).toBeNull();
  const params = saved(); Object.assign(params.panels.a!, { params: { html: 'bad' } });
  expect(sanitizeWorkspaceLayout(params, ids)).toBeNull();
  expect(sanitizeWorkspaceLayout({ ...saved(), floatingGroups: [{ id: 'bad' }] }, ids)).toBeNull();
});
it('bounds depth and nodes and rejects malformed or duplicate ids', () => {
  const duplicate = saved(); duplicate.grid.root.data.push(leaf('three', ['a']));
  expect(sanitizeWorkspaceLayout(duplicate, ids)).toBeNull();
  const deep = saved();
  let node: unknown = leaf('one', ['a']);
  for (let depth = 0; depth < 30; depth++) node = { type: 'branch', size: 100, data: [node] };
  expect(sanitizeWorkspaceLayout({ ...deep, grid: { ...deep.grid, root: node } }, ids)).toBeNull();
  expect(sanitizeWorkspaceLayout('bad', ids)).toBeNull();
  expect(sanitizeWorkspaceLayout({ ...saved(), grid: { ...saved().grid, width: Infinity } }, ids)).toBeNull();
});
