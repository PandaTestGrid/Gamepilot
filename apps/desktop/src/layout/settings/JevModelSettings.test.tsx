/** 设置 → Jev 模型：Base URL / 模型 / Key 本机保存，可测试连接。 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/jev/jev-rpc', () => ({ jevTest: vi.fn() }));

import { JevModelSettings } from '@/layout/settings/JevModelSettings';
import { jevTest } from '@/lib/jev/jev-rpc';
import { DEFAULT_JEV_CONFIG, useJevModelStore } from '@/stores/jevModel.store';

const testMock = vi.mocked(jevTest);

beforeEach(() => {
  localStorage.clear();
  useJevModelStore.setState({ config: DEFAULT_JEV_CONFIG });
  testMock.mockReset();
});

describe('Jev 模型设置', () => {
  it('渲染默认 Base URL / 模型 / Key，并写入本机配置', () => {
    render(<JevModelSettings />);
    expect(screen.getByTestId('jev-model-base-url')).toHaveValue('https://tokenapi.happyelements.net/v1/systemone');
    expect(screen.getByTestId('jev-model-id')).toHaveValue('typesafe/jev-1.14.0');
    fireEvent.change(screen.getByTestId('jev-model-key'), { target: { value: 'secret' } });
    expect(useJevModelStore.getState().config.apiKey).toBe('secret');
  });

  it('测试连接：成功显示模型与 token 用量', async () => {
    testMock.mockResolvedValue({ ok: true, model: 'jev-1.14.0', inputTokens: 12, outputTokens: 2 });
    render(<JevModelSettings />);
    fireEvent.change(screen.getByTestId('jev-model-key'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByTestId('jev-model-test'));
    await waitFor(() => expect(screen.getByText(/连接成功/)).toBeInTheDocument());
    expect(testMock).toHaveBeenCalledWith({
      baseUrl: 'https://tokenapi.happyelements.net/v1/systemone',
      model: 'typesafe/jev-1.14.0',
      apiKey: 'secret',
    });
  });

  it('测试连接失败显示引擎错误；Key 为空时按钮禁用', async () => {
    render(<JevModelSettings />);
    expect(screen.getByTestId('jev-model-test')).toBeDisabled();
    fireEvent.change(screen.getByTestId('jev-model-key'), { target: { value: 'secret' } });
    testMock.mockRejectedValue(new Error('401 unauthorized'));
    fireEvent.click(screen.getByTestId('jev-model-test'));
    expect(await screen.findByRole('alert')).toHaveTextContent('401 unauthorized');
  });
});
