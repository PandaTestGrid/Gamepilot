import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ClassifierReportPanel } from './ClassifierReportPanel';
import { formatPercent, splitText, worstConfusions } from './classifier-report-logic';
import { reportFixture } from './classifier-report.fixture';

describe('ClassifierReportPanel', () => {
  it('显示总准确率、样本数、输入尺寸、目标窗口、切分与参数量', () => {
    render(<ClassifierReportPanel report={reportFixture()} />);
    expect(screen.getByTestId('clf-accuracy')).toHaveTextContent('98.1%');
    expect(screen.getByTestId('clf-val-samples')).toHaveTextContent('452');
    const panel = screen.getByTestId('clf-report');
    expect(panel).toHaveTextContent('32×96');
    expect(panel).toHaveTextContent('77×255（42×57 ~ 102×256）');
    expect(panel).toHaveTextContent('按来源 · 训练 2 / 验证 1');
    expect(panel).toHaveTextContent('80,639');
    expect(panel).toHaveTextContent('4.8 ms / 100');
  });

  it('每类准确率：lowSupport 灰显并带说明，accuracy:null 显示「—」不崩', () => {
    render(<ClassifierReportPanel report={reportFixture()} />);
    expect(screen.getByTestId('clf-class-6')).toHaveTextContent('n=40');
    expect(screen.getByTestId('clf-class-6')).toHaveTextContent('85.0%');
    expect(screen.getByTestId('clf-class-6')).not.toHaveAttribute('data-low-support');
    const low = screen.getByTestId('clf-class-A');
    expect(low).toHaveAttribute('data-low-support', 'true');
    expect(low).toHaveClass('opacity-50');
    expect(low).toHaveAttribute('title', expect.stringContaining('样本少'));
    const empty = screen.getByTestId('clf-class-大王');
    expect(empty).toHaveTextContent('n=0');
    expect(empty).toHaveTextContent('—');
  });

  it('混淆矩阵：每格有可访问名称与计数，最易混淆的格子被标记', () => {
    render(<ClassifierReportPanel report={reportFixture()} />);
    const matrix = screen.getByRole('table', { name: '混淆矩阵' });
    expect(within(matrix).getByRole('cell', { name: '真实 6，预测 9：5' })).toHaveTextContent('5');
    expect(within(matrix).getByRole('cell', { name: '真实 9，预测 9：43' })).toHaveAttribute('data-count', '43');
    expect(within(matrix).getByRole('cell', { name: '真实 大王，预测 大王：0' })).toHaveTextContent('');
    expect(within(matrix).getAllByRole('cell')).toHaveLength(16);
    expect(within(matrix).getByRole('cell', { name: '真实 6，预测 9：5' })).toHaveAttribute('data-worst', 'true');
    expect(within(matrix).getByRole('cell', { name: '真实 9，预测 9：43' })).not.toHaveAttribute('data-worst');
    expect(within(matrix).getByRole('columnheader', { name: '6' })).toBeInTheDocument();
    expect(within(matrix).getByRole('rowheader', { name: '大王' })).toBeInTheDocument();
    const worst = screen.getByTestId('clf-worst');
    expect(worst).toHaveTextContent('6 → 9 · 5');
    expect(worst).toHaveTextContent('6 → A · 1');
    expect(worst).toHaveTextContent('9 → 6 · 1');
  });

  it('警告逐条显示；没有警告时不渲染警告列表', () => {
    const { rerender } = render(<ClassifierReportPanel report={reportFixture()} />);
    expect(screen.getByTestId('clf-warnings')).toHaveTextContent('类别 大王 在验证集中没有样本');
    rerender(<ClassifierReportPanel report={reportFixture({ warnings: [] })} />);
    expect(screen.queryByTestId('clf-warnings')).not.toBeInTheDocument();
    rerender(<ClassifierReportPanel report={reportFixture({ warnings: undefined })} />);
    expect(screen.queryByTestId('clf-warnings')).not.toBeInTheDocument();
  });

  it('单来源退化切分用退化文案；验证准确率为 null 不崩；没有混淆也不显示最易混淆', () => {
    render(<ClassifierReportPanel report={reportFixture({
      val: { samples: 0, accuracy: null },
      split: { by: 'group', trainGroups: ['rec:1'], valGroups: ['rec:1'], fallback: 'frame-block' },
      confusion: { labels: ['6', '9'], matrix: [[3, 0], [0, 2]] },
      perClass: [],
    })} />);
    expect(screen.getByTestId('clf-accuracy')).toHaveTextContent('—');
    expect(screen.getByTestId('clf-report')).toHaveTextContent('按帧段');
    expect(screen.queryByTestId('clf-worst')).not.toBeInTheDocument();
  });

  it('容忍缺行 / 缺列 / 非法数的矩阵，空矩阵不渲染表格', () => {
    const { rerender } = render(<ClassifierReportPanel report={reportFixture({
      confusion: { labels: ['6', '9'], matrix: [[3, Number.NaN], []] },
    })} />);
    expect(screen.getByRole('cell', { name: '真实 6，预测 9：0' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '真实 9，预测 6：0' })).toBeInTheDocument();
    rerender(<ClassifierReportPanel report={reportFixture({ confusion: { labels: [], matrix: [] } })} />);
    expect(screen.queryByRole('table', { name: '混淆矩阵' })).not.toBeInTheDocument();
  });

  it('15 类矩阵：全部单元格都在，宽度由列数决定（紧凑热力表）', () => {
    const labels = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2', '小王', '大王'];
    const matrix = labels.map((_, row) => labels.map((__, col) => (row === col ? 10 : 0)));
    render(<ClassifierReportPanel report={reportFixture({ confusion: { labels, matrix } })} />);
    const table = screen.getByRole('table', { name: '混淆矩阵' });
    expect(within(table).getAllByRole('cell')).toHaveLength(225);
    expect(table).toHaveStyle({ minWidth: '298px' });
    expect(screen.queryByTestId('clf-worst')).not.toBeInTheDocument();
  });

  it('文案守卫：不出现解释性段落', () => {
    render(<ClassifierReportPanel report={reportFixture({ warnings: [] })} />);
    const panel = screen.getByTestId('clf-report');
    expect(panel.querySelectorAll('p')).toHaveLength(0);
    expect(panel).not.toHaveTextContent('用于');
    expect(panel).not.toHaveTextContent('请');
  });
});

describe('classifier-report-logic', () => {
  it('formatPercent 处理 null / NaN / 0', () => {
    expect(formatPercent(0.9812)).toBe('98.1%');
    expect(formatPercent(0)).toBe('0.0%');
    expect(formatPercent(null)).toBe('—');
    expect(formatPercent(undefined)).toBe('—');
    expect(formatPercent(Number.NaN)).toBe('—');
  });

  it('worstConfusions 按计数降序、并列按占比，limit 截断', () => {
    const confusion = { labels: ['a', 'b', 'c'], matrix: [[5, 2, 2], [1, 9, 0], [4, 0, 6]] };
    const worst = worstConfusions(confusion, 3);
    expect(worst.map((item) => [item.row, item.col, item.count])).toEqual([[2, 0, 4], [0, 1, 2], [0, 2, 2]]);
    expect(worst[0]?.rate).toBeCloseTo(0.4);
    expect(worstConfusions(confusion, 1)).toHaveLength(1);
    expect(worstConfusions(confusion, 0)).toEqual([]);
  });

  it('splitText 各形态', () => {
    expect(splitText(undefined)).toBe('—');
    expect(splitText({ by: 'frame', trainGroups: [], valGroups: [], fallback: null })).toBe('按画面');
    expect(splitText({ by: 'group', trainGroups: [], valGroups: [], fallback: 'image' })).toBe('按图');
    expect(splitText({ by: 'group', trainGroups: [], valGroups: [], fallback: 'frame-random' })).toBe('随机帧');
    expect(splitText({ by: 'group', trainGroups: [], valGroups: [], fallback: 'other' })).toBe('other');
  });
});
