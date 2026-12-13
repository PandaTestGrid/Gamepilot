import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DatasetSample } from '@/lib/rpc';

vi.mock('@/lib/rpc', () => ({
  previewYolo: vi.fn(),
  yoloSetModel: vi.fn(() => Promise.resolve()),
}));

import { previewYolo, yoloSetModel } from '@/lib/rpc';
import { ModelVerification } from './ModelVerification';

const sample = (label: string, rect: readonly [number, number, number, number]): DatasetSample => ({
  label,
  source: 'workflow',
  image: 'data:image/png;base64,AAAA',
  width: 100,
  height: 100,
  rect,
  boxList: [{ label, rect }],
});

const samples = [sample('敌人', [0, 0, 0.5, 0.5])];

beforeEach(() => {
  vi.mocked(previewYolo).mockReset();
  vi.mocked(yoloSetModel).mockReset().mockResolvedValue({} as never);
});

describe('模型验证', () => {
  it('数据集没有带标注的图片时给出提示，不跑预览', () => {
    render(
      <ModelVerification
        deviceId="dev-1"
        modelName="model-a"
        currentModel="model-a"
        classes={['敌人']}
        samples={[]}
        imgsz={640}
      />,
    );
    expect(screen.getByTestId('ws-verify-empty')).toBeInTheDocument();
    expect(previewYolo).not.toHaveBeenCalled();
  });

  it('按当前模型跑一遍：图上叠标注和预测框，并给出召回/准确', async () => {
    vi.mocked(previewYolo).mockResolvedValue({
      dets: [{ class: '敌人', conf: 0.8, bbox: [0, 0, 50, 50] }],
      ms: 1,
      inferMs: 1,
      queueMs: 0,
      device: 'cuda',
      width: 100,
      height: 100,
    });
    render(
      <ModelVerification
        deviceId="dev-1"
        modelName="model-a"
        currentModel="model-a"
        classes={['敌人']}
        samples={samples}
        imgsz={640}
      />,
    );
    fireEvent.click(screen.getByTestId('ws-verify-run'));
    await waitFor(() => expect(screen.getByTestId('ws-verify-summary')).toBeInTheDocument());
    expect(yoloSetModel).not.toHaveBeenCalled();
    expect(previewYolo).toHaveBeenCalledWith(
      'dev-1',
      expect.objectContaining({ classes: ['敌人'], targetImage: 'data:image/png;base64,AAAA', conf: 0.25 }),
    );
    expect(screen.getByTestId('ws-verify-summary')).toHaveTextContent('100%');
  });

  it('选中的不是当前模型时先切换再验证', async () => {
    vi.mocked(previewYolo).mockResolvedValue({
      dets: [],
      ms: 1,
      inferMs: 1,
      queueMs: 0,
      device: 'cuda',
      width: 100,
      height: 100,
    });
    const onSwitched = vi.fn();
    render(
      <ModelVerification
        deviceId="dev-1"
        modelName="model-b"
        currentModel="model-a"
        classes={['敌人']}
        samples={samples}
        imgsz={640}
        onSwitched={onSwitched}
      />,
    );
    fireEvent.click(screen.getByTestId('ws-verify-run'));
    await waitFor(() => expect(previewYolo).toHaveBeenCalled());
    expect(yoloSetModel).toHaveBeenCalledWith('model-b');
    expect(onSwitched).toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('已切换到 model-b');
  });

  it('预览报错时显示原因，不吞掉', async () => {
    vi.mocked(previewYolo).mockRejectedValue(new Error('还没有可用画面'));
    render(
      <ModelVerification
        deviceId="dev-1"
        modelName="model-a"
        currentModel="model-a"
        classes={['敌人']}
        samples={samples}
        imgsz={640}
      />,
    );
    fireEvent.click(screen.getByTestId('ws-verify-run'));
    expect(await screen.findByRole('alert')).toHaveTextContent('还没有可用画面');
  });
});
