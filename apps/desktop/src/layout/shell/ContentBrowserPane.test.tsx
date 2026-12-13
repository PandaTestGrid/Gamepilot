/**
 * 底部内容浏览器：只放素材缩略图（项目树已移到右栏「工作区」）。
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ContentBrowserPane } from '@/layout/shell/ContentBrowserPane';
import { useDeviceStore } from '@/stores/device.store';

vi.mock('@/features/device/screen/material-area', () => ({
  ConnectedMaterialArea: () => <div data-testid="material-grid" />,
}));

beforeEach(() => {
  useDeviceStore.setState({ activeId: 'dev-1', devices: [], gridView: false });
});

describe('内容浏览器', () => {
  it('只剩素材网格，不再重复摆项目树/分隔线（项目树在右栏工作区）', () => {
    render(<ContentBrowserPane />);

    expect(screen.getByTestId('material-grid')).toBeInTheDocument();
    expect(screen.queryByTestId('project-tree')).toBeNull();
    expect(screen.queryAllByRole('separator')).toHaveLength(0);
  });
});
