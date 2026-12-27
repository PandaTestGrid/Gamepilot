import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { AiLiveAvatar } from './AiLiveAvatar';

describe('AiLiveAvatar', () => {
  it('小猫无 WebGL 时保持猫形占位，不自动切换成领航员 SVG', () => {
    render(<AiLiveAvatar phase="listening" />);
    const avatar = screen.getByTestId('ai-live-avatar');
    expect(avatar).toHaveAttribute('role', 'img');
    expect(avatar).toHaveAttribute('aria-label', 'GamePilot 小猫');
    expect(avatar).toHaveAttribute('data-kind', 'cat');
    expect(avatar).toHaveAttribute('data-phase', 'listening');
    expect(avatar).toHaveAttribute('data-renderer', 'fallback');
    expect(avatar.querySelector('canvas')).toBeNull();
    expect(avatar.querySelector('svg.ai-live-avatar__fallback')).toBeNull();
    expect(avatar.querySelector('svg.lucide-cat')).not.toBeNull();
  });

  it('选择领航员时展示固定 SVG，并随阶段更新同一节点', () => {
    const { rerender } = render(<AiLiveAvatar phase="listening" kind="pilot" />);
    const avatar = screen.getByTestId('ai-live-avatar');
    expect(avatar).toHaveAttribute('aria-label', 'GamePilot 领航员');
    expect(avatar).toHaveAttribute('data-kind', 'pilot');
    expect(avatar).toHaveAttribute('data-renderer', 'pilot');
    expect(avatar.querySelector('canvas')).toBeNull();
    expect(avatar.querySelector('svg.ai-live-avatar__fallback')).not.toBeNull();
    expect(avatar.querySelector('svg.lucide-cat')).toBeNull();

    rerender(<AiLiveAvatar phase="speaking" kind="pilot" />);
    expect(screen.getByTestId('ai-live-avatar')).toBe(avatar);
    expect(avatar).toHaveAttribute('data-phase', 'speaking');
  });
});
