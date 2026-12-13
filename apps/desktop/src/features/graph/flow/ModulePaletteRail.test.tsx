/**
 * 画布左侧模块栏：只放 Palette，可收起/展开；详情在画布右侧（`ModuleDetailsRail`）。
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ModulePaletteRail } from '@/features/graph/flow/ModulePaletteRail';

vi.mock('@/features/graph/flow/ModulePalette', () => ({
  ModulePalette: () => <div data-testid="module-palette" />,
}));

describe('画布左侧模块栏', () => {
  it('模块栏在画布左侧，可展开/收起，不再提供详情 Tab', async () => {
    const user = userEvent.setup();
    render(
      <ModulePaletteRail>
        <div data-testid="canvas-body" />
      </ModulePaletteRail>,
    );

    expect(screen.getByTestId('module-palette')).toBeInTheDocument();
    expect(screen.getByTestId('canvas-body')).toBeInTheDocument();
    expect(screen.getAllByRole('separator')).toHaveLength(1);
    expect(screen.queryByText('详情')).toBeNull();

    await user.click(screen.getByTestId('module-palette-toggle'));
    expect(screen.getByTestId('module-palette')).toBeInTheDocument();
  });
});
