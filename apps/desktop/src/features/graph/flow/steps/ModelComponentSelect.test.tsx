import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ModelComponentSelect } from './ModelComponentSelect';
import { listModelComponents } from '@/lib/rpc/model-components';
vi.mock('@/lib/rpc/model-components', () => ({ listModelComponents: vi.fn() }));
const base = { name: 'Local model', version: '1', running: false, sizeBytes: 1, path: '' };
it('offers installed components only, keeps a missing selection visible and reloads after installation', async () => {
  vi.mocked(listModelComponents).mockResolvedValue({ root: '', components: [
    { ...base, id: 'installed', installed: true }, { ...base, id: 'uninstalled', installed: false },
  ] });
  const onChange = vi.fn();
  render(<ModelComponentSelect value="missing" disabled={false} className="" onChange={onChange} />);
  await screen.findByRole('option', { name: 'Local model · 1' });
  expect(screen.getByRole('option', { name: 'missing（未安装）' })).toBeDisabled();
  expect(screen.queryByRole('option', { name: 'uninstalled' })).not.toBeInTheDocument();
  expect(screen.getAllByRole('option')).toHaveLength(3);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'installed' } });
  expect(onChange).toHaveBeenCalledWith('installed');
  vi.mocked(listModelComponents).mockResolvedValue({ root: '', components: [{ ...base, id: 'missing', installed: true }] });
  await act(async () => { window.dispatchEvent(new Event('gamepilot:model-components-changed')); await Promise.resolve(); });
  await waitFor(() => expect(screen.queryByRole('option', { name: 'missing（未安装）' })).not.toBeInTheDocument());
});
it('reports a concise list failure', async () => {
  vi.mocked(listModelComponents).mockRejectedValue(new Error('引擎未连接'));
  render(<ModelComponentSelect value="" disabled={false} className="" onChange={vi.fn()} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('引擎未连接');
});
