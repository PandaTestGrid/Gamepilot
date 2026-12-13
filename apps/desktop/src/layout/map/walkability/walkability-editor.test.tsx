import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WalkabilityEditor } from './walkability-editor';
import { draftLimit, nativePoint, rectangleOperation } from './walkability-editor-logic';
import { loadWalkability, previewWalkability, saveWalkability, type WalkabilitySnapshot } from '@/lib/rpc/nav-walkability';
vi.mock('./walkability-ai-tiles', () => ({ WalkabilityAiTiles: () => null }));
vi.mock('./WalkabilityAiRegion', () => ({ WalkabilityAiRegion: () => null }));
vi.mock('@/lib/rpc/nav-walkability', () => ({ loadWalkability: vi.fn(), previewWalkability: vi.fn(), saveWalkability: vi.fn() }));
const snapshot: WalkabilitySnapshot = { mapId: 'a', revision: 7, saved: true, width: 100, height: 50, preview: 'mask-preview', previewWidth: 100, previewHeight: 50, mask: 'native-mask', manualLocks: 'locks', encoding: 'png-gray-0-1-2', counts: { unknown: 5000, blocked: 0, walkable: 0 } };
function mount(extra: Partial<Parameters<typeof WalkabilityEditor>[0]> = {}) {
  return render(<WalkabilityEditor mapId="a" width={100} height={50} originalImage="source-image" onClose={vi.fn()} onSaved={vi.fn()} {...extra} />);
}
beforeEach(() => { vi.clearAllMocks(); vi.mocked(loadWalkability).mockResolvedValue(snapshot); vi.mocked(previewWalkability).mockResolvedValue(snapshot); vi.mocked(saveWalkability).mockResolvedValue({ ...snapshot, revision: 8 }); });
describe('walkability coordinate operations', () => {
  it('scales against the rendered image including pan/zoom and clamps pointer capture outside', () => {
    expect(nativePoint(130, 60, { left: 30, top: 10, width: 200, height: 100 }, 1000, 500)).toEqual({ x: 500, y: 250 });
    expect(nativePoint(-100, 500, { left: 30, top: 10, width: 200, height: 100 }, 1000, 500)).toEqual({ x: 0, y: 499 });
  });
  it('includes the final pixel in half-open rectangles and protects unknown edits', () => {
    expect(rectangleOperation({ x: 4, y: 9 }, { x: 2, y: 7 }, 0)).toEqual({ kind: 'rect', x: 2, y: 7, width: 3, height: 3, state: 0, source: 'manual' });
  });
  it('bounds operation and point batches', () => {
    const operation = rectangleOperation({ x: 0, y: 0 }, { x: 1, y: 1 }, 2);
    expect(draftLimit({ operations: Array.from({ length: 257 }, () => operation) })).toBeTruthy();
    expect(draftLimit({ operations: [{ kind: 'stroke', state: 2, radius: 2, points: Array.from({ length: 4097 }, () => ({ x: 0, y: 0 })) }] })).toBeTruthy();
  });
});
describe('WalkabilityEditor', () => {
  it('keeps keyboard focus and ARIA relationships inside each retained project editor', async () => {
    render(<><WalkabilityEditor mapId="a" width={100} height={50} originalImage="first" onClose={vi.fn()} onSaved={vi.fn()} /><WalkabilityEditor mapId="b" width={100} height={50} originalImage="second" onClose={vi.fn()} onSaved={vi.fn()} /></>);
    await waitFor(() => expect(screen.getAllByText('已保存 · r7')).toHaveLength(2));
    const editors = screen.getAllByRole('region', { name: '通行蒙版编辑器' });
    const firstMask = within(editors[0]!).getByRole('tab', { name: '通行处理' });
    const secondImage = within(editors[1]!).getByRole('tab', { name: '图像调整' });
    const secondMask = within(editors[1]!).getByRole('tab', { name: '通行处理' });
    expect(firstMask.id).not.toBe(secondMask.id);
    fireEvent.keyDown(secondImage, { key: 'ArrowRight' });
    expect(secondMask).toHaveFocus();
    expect(secondMask).toHaveAttribute('aria-selected', 'true');
    expect(firstMask).toHaveAttribute('aria-selected', 'false');
    const panel = within(editors[1]!).getByRole('tabpanel');
    expect(panel.id).toBe(secondMask.getAttribute('aria-controls'));
    expect(panel).toHaveAttribute('aria-labelledby', secondMask.id);
  });
  it('defaults to three simultaneous views and independently toggles them with at least one visible',async()=>{
    mount();await screen.findByText('已保存 · r7');
    expect(screen.getByRole('heading',{name:'通行区域'})).toBeInTheDocument();
    expect(screen.getByRole('region',{name:'通行蒙版编辑器'})).toBeInTheDocument();
    expect(screen.getAllByTestId('walkability-viewport')).toHaveLength(3);
    for (const label of ['原图', '蒙版', '叠加']) expect(screen.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '原图' }));
    expect(screen.getAllByTestId('walkability-viewport')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '蒙版' }));
    expect(screen.getAllByTestId('walkability-viewport')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '叠加' }));
    expect(screen.getAllByTestId('walkability-viewport')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button',{name:'对比'}));
    expect(screen.getAllByTestId('walkability-viewport')).toHaveLength(3);
    expect(screen.getByRole('region',{name:'原图'})).toBeVisible();
    expect(screen.getByRole('region',{name:'通行蒙版'})).toBeVisible();
    expect(screen.getByRole('button',{name:'对比'})).toHaveAttribute('aria-pressed','true');
    expect(screen.getByRole('tab',{name:'图像调整'})).toBeTruthy();
  });
  it('switches original-only processing to overlay but preserves comparison during processing',async()=>{
    mount();
    await waitFor(() => expect(screen.getByRole('checkbox',{name:'反相'}).closest('fieldset')?.disabled).toBe(false));
    fireEvent.click(screen.getByRole('button',{name:'蒙版'}));
    fireEvent.click(screen.getByRole('button',{name:'叠加'}));
    fireEvent.click(screen.getByRole('checkbox',{name:'反相'}));
    expect(screen.getByRole('button',{name:'叠加'})).toHaveAttribute('aria-pressed','true');
    expect(screen.getAllByTestId('walkability-viewport')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button',{name:'对比'}));
    fireEvent.click(screen.getByRole('checkbox',{name:'反相'}));
    expect(screen.getByRole('button',{name:'对比'})).toHaveAttribute('aria-pressed','true');
    expect(screen.getAllByTestId('walkability-viewport')).toHaveLength(3);
  });
  it('loads a bounded display image without decoding full-native mask data', async () => {
    mount(); await waitFor(() => expect(loadWalkability).toHaveBeenCalledWith('a'));
    expect(await screen.findByText('已保存 · r7')).toBeTruthy();
    expect(document.querySelector('canvas')).toBeNull();
    expect(document.querySelector('image[href="native-mask"]')).toBeNull();
    expect(document.querySelector('image[href="mask-preview"]')).not.toBeNull();
  });
  it('applies processing immediately and automatically persists its CAS revision without save or confirmation controls', async () => {
    const close = vi.fn(), saved = vi.fn(), confirm = vi.spyOn(window, 'confirm');
    mount({ onClose: close, onSaved: saved });
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '反相' }).closest('fieldset')?.disabled).toBe(false));
    fireEvent.click(screen.getByRole('checkbox', { name: '反相' }));
    expect(screen.queryByText('预览处理')).toBeNull();
    expect(screen.queryByText('应用处理')).toBeNull();
    expect(screen.queryByText('取消预览')).toBeNull();
    expect(screen.queryByRole('button', { name: '保存通行区域' })).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(saveWalkability).toHaveBeenCalledOnce(), { timeout: 2000 });
    const [id, revision, draft] = vi.mocked(saveWalkability).mock.calls[0]!;
    expect(id).toBe('a'); expect(revision).toBe(7); expect(draft.operations).toEqual([]); expect(draft.candidate?.walkableThreshold).toBe(128);
    expect(saved).toHaveBeenCalledWith('a');
    expect(close).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled(); confirm.mockRestore();
  });
  it('finishes a clean editor without an unnecessary persistence request', async () => {
    const close = vi.fn(); mount({ onClose: close });
    await waitFor(() => expect(screen.getByRole('button', { name: '完成' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(saveWalkability).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
  it('flushes on finish immediately and locks repeated finish and Escape until persistence succeeds', async () => {
    let resolve!: (value: WalkabilitySnapshot) => void;
    vi.mocked(saveWalkability).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const close = vi.fn(); mount({ onClose: close });
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '反相' }).closest('fieldset')?.disabled).toBe(false));
    fireEvent.click(screen.getByRole('checkbox', { name: '反相' }));
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    await waitFor(() => expect(saveWalkability).toHaveBeenCalledOnce());
    const finish = screen.getByRole('button', { name: '同步中…' });
    expect(finish).toBeDisabled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.click(finish);
    fireEvent.keyDown(screen.getByRole('region', { name: '通行蒙版编辑器' }), { key: 'Escape' });
    expect(close).not.toHaveBeenCalled();
    expect(saveWalkability).toHaveBeenCalledOnce();
    await act(async () => { resolve({ ...snapshot, revision: 8 }); await Promise.resolve(); });
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
  });
  it('keeps a failed finish editable and retries through finish without a discard dialog', async () => {
    vi.mocked(saveWalkability).mockRejectedValueOnce(new Error('保存失败'));
    const close = vi.fn(); mount({ onClose: close });
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '反相' }).closest('fieldset')?.disabled).toBe(false));
    fireEvent.click(screen.getByRole('checkbox', { name: '反相' }));
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败');
    expect(close).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('checkbox', { name: '反相' })).toBeEnabled();
    await waitFor(() => expect(screen.getByRole('button', { name: '完成' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(saveWalkability).toHaveBeenCalledTimes(2);
  });
  it('flushes pending changes on Escape without native confirmation', async () => {
    const close = vi.fn(), confirm = vi.spyOn(window, 'confirm');
    mount({ onClose: close });
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '反相' }).closest('fieldset')?.disabled).toBe(false));
    fireEvent.click(screen.getByRole('checkbox', { name: '反相' }));
    fireEvent.keyDown(screen.getByRole('region', { name: '通行蒙版编辑器' }), { key: 'Escape' });
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(saveWalkability).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled(); confirm.mockRestore();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
  it('ignores stale map loads after switching sessions', async () => {
    let resolve!: (value: WalkabilitySnapshot) => void;
    vi.mocked(loadWalkability).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const props = { width: 100, height: 50, originalImage: null, onClose: vi.fn(), onSaved: vi.fn() };
    const rendered = render(<WalkabilityEditor {...props} mapId="a" />);
    await waitFor(() => expect(loadWalkability).toHaveBeenCalledWith('a'));
    rendered.rerender(<WalkabilityEditor {...props} mapId="b" />);
    await act(async () => { resolve({ ...snapshot, revision: 99 }); await Promise.resolve(); });
    await waitFor(() => expect(screen.getByText('已保存 · r7')).toBeTruthy());
    expect(screen.queryByText('已保存 · r99')).toBeNull();
  });
  it('does not notify the host when save resolves after unmount', async () => {
    let resolve!: (value: WalkabilitySnapshot) => void;
    vi.mocked(saveWalkability).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const saved = vi.fn(); const rendered = mount({ onSaved: saved });
    await waitFor(() => expect(screen.getByRole('checkbox',{name:'反相'}).closest('fieldset')?.disabled).toBe(false));
    expect(screen.queryByText('预览处理')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox',{name:'反相'}));
    await waitFor(() => expect(saveWalkability).toHaveBeenCalledOnce(), { timeout: 2000 });
    rendered.unmount();
    await act(async () => { resolve({ ...snapshot, revision: 8 }); await Promise.resolve(); });
    expect(saved).not.toHaveBeenCalled();
  });
  it('exposes load failures and retries accessibly', async () => {
    vi.mocked(loadWalkability).mockRejectedValueOnce(new Error('revision conflict'));
    mount(); expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'revision conflict');
    fireEvent.click(screen.getByText('重试')); await waitFor(() => expect(loadWalkability).toHaveBeenCalledTimes(2));
  });
});
