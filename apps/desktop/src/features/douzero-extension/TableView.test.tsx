import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { TableView, type TableViewProps } from './TableView';

const noPlay = { self: [], up: [], down: [] };
const noPass = { self: false, up: false, down: false };

function props(over: Partial<TableViewProps> = {}): TableViewProps {
  return {
    hand: [],
    bottom: [],
    played: noPlay,
    passed: noPass,
    remaining: null,
    landlord: null,
    turn: null,
    advice: null,
    unseen: null,
    ...over,
  };
}

function ranksOf(container: HTMLElement): number[] {
  return Array.from(container.querySelectorAll('[data-rank]')).map((node) => Number(node.getAttribute('data-rank')));
}

function hand(): HTMLElement {
  return screen.getByTestId('dz-hand');
}

describe('TableView', () => {
  it('根节点是带名称的 SVG，铺满容器、保持比例', () => {
    render(<TableView {...props()} />);
    const root = screen.getByLabelText('牌桌');
    expect(root.tagName.toLowerCase()).toBe('svg');
    expect(root.getAttribute('width')).toBe('100%');
    expect(root.getAttribute('height')).toBe('100%');
    expect(root.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
    expect(root.getAttribute('viewBox')).toMatch(/^0 0 \d+ \d+$/);
    expect(root.getAttribute('role')).toBeNull();
  });

  describe('手牌', () => {
    it('从大到小排列（大王最左），不论传入顺序', () => {
      render(<TableView {...props({ hand: [3, 17, 30, 5, 20, 14, 10, 3] })} />);
      expect(ranksOf(hand())).toEqual([30, 20, 17, 14, 10, 5, 3, 3]);
    });

    it('牌面文字：点数、J/Q/K/A、王', () => {
      render(<TableView {...props({ hand: [20, 12, 3] })} />);
      expect(within(hand()).getByLabelText('小王')).toBeTruthy();
      expect(within(hand()).getByLabelText('Q')).toBeTruthy();
      expect(hand().querySelector('[data-rank="20"]')?.textContent).toBe('小小王');
      expect(hand().querySelector('[data-rank="12"]')?.textContent).toBe('QQ');
      expect(hand().querySelector('.dz-table-card.is-joker')).not.toBeNull();
    });

    it('20 张手牌都在 viewBox 内', () => {
      const cards = [30, 20, 17, 17, 17, 14, 14, 13, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 3];
      render(<TableView {...props({ hand: cards })} />);
      const nodes = Array.from(hand().querySelectorAll<SVGGElement>('[data-rank]'));
      expect(nodes).toHaveLength(20);
      for (const node of nodes) {
        const match = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(node.style.transform);
        const x = Number(match?.[1]);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x + 84).toBeLessThanOrEqual(1000);
      }
    });

    it('空手牌不画任何牌', () => {
      render(<TableView {...props()} />);
      expect(hand().querySelectorAll('[data-rank]')).toHaveLength(0);
    });
  });

  describe('建议', () => {
    it('重复牌只高亮建议的张数：[3,3,4,5] 建议 [3] 只抬一张 3', () => {
      render(<TableView {...props({ hand: [3, 3, 4, 5], advice: [3] })} />);
      const lifted = hand().querySelectorAll('[data-recommended="true"]');
      expect(lifted).toHaveLength(1);
      expect(lifted[0]?.getAttribute('data-rank')).toBe('3');
      expect(hand().querySelectorAll('[data-rank="3"]')).toHaveLength(2);
    });

    it('多点数建议（三带一）与手牌里更多的同点数', () => {
      render(<TableView {...props({ hand: [9, 9, 9, 9, 5, 3], advice: [9, 9, 9, 3] })} />);
      const lifted = Array.from(hand().querySelectorAll('[data-recommended="true"]')).map((n) => n.getAttribute('data-rank'));
      expect(lifted.sort()).toEqual(['3', '9', '9', '9']);
    });

    it('推荐牌抬高约 12% 牌高，其余牌不动', () => {
      render(<TableView {...props({ hand: [4, 3], advice: [3] })} />);
      const y = (rank: number): number => {
        const node = hand().querySelector<SVGGElement>(`[data-rank="${rank}"]`);
        return Number(/, ([-\d.]+)px\)/.exec(node?.style.transform ?? '')?.[1]);
      };
      expect(y(4) - y(3)).toBeCloseTo(118 * 0.12);
    });

    it('建议为 null：没有高亮，也没有「不出」药丸', () => {
      render(<TableView {...props({ hand: [3, 4], advice: null })} />);
      expect(hand().querySelector('[data-recommended]')).toBeNull();
      expect(screen.queryByTestId('dz-advice-pass')).toBeNull();
    });

    it('建议为 []：显示「不出」药丸，手牌不高亮', () => {
      render(<TableView {...props({ hand: [3, 4], advice: [] })} />);
      expect(screen.getByTestId('dz-advice-pass').textContent).toBe('不出');
      expect(hand().querySelector('[data-recommended]')).toBeNull();
    });
  });

  describe('底牌', () => {
    it('有底牌时画出 3 张', () => {
      render(<TableView {...props({ bottom: [14, 3, 30] })} />);
      expect(ranksOf(screen.getByTestId('dz-bottom'))).toEqual([30, 14, 3]);
      expect(screen.queryByTestId('dz-bottom-empty')).toBeNull();
    });

    it('未知时画 3 个占位框，没有文字', () => {
      render(<TableView {...props()} />);
      const slots = screen.getByTestId('dz-bottom-empty');
      expect(slots.querySelectorAll('rect')).toHaveLength(3);
      expect(slots.textContent).toBe('');
      expect(screen.queryByTestId('dz-bottom')).toBeNull();
    });
  });

  describe('座位', () => {
    const game = { remaining: { self: 17, up: 20, down: 2 }, landlord: 'up' as const, turn: 'down' as const };

    it('三个座位徽章：名字、地主/农民、剩余张数', () => {
      const { container } = render(<TableView {...props(game)} />);
      const seat = (name: string): Element => container.querySelector(`[data-seat="${name}"]`)!;
      expect(seat('up').textContent).toContain('上家');
      expect(seat('down').textContent).toContain('下家');
      expect(seat('self').textContent).toContain('我');
      expect(screen.getByTestId('dz-role-up').textContent).toBe('地主');
      expect(screen.getByTestId('dz-role-down').textContent).toBe('农民');
      expect(screen.getByTestId('dz-role-self').textContent).toBe('农民');
      expect(seat('up').getAttribute('data-landlord')).toBe('true');
      expect(seat('down').getAttribute('data-landlord')).toBeNull();
      expect(screen.getByTestId('dz-remaining-up').textContent).toBe('20');
      expect(screen.getByTestId('dz-remaining-down').textContent).toBe('2');
      expect(screen.getByTestId('dz-remaining-self').textContent).toBe('17');
    });

    it('地主是我自己', () => {
      render(<TableView {...props({ ...game, landlord: 'self' })} />);
      expect(screen.getByTestId('dz-role-self').textContent).toBe('地主');
      expect(screen.getByTestId('dz-role-up').textContent).toBe('农民');
    });

    it('地主未知：不显示身份', () => {
      render(<TableView {...props({ ...game, landlord: null })} />);
      expect(screen.queryByTestId('dz-role-up')).toBeNull();
      expect(screen.queryByTestId('dz-role-down')).toBeNull();
      expect(screen.queryByTestId('dz-role-self')).toBeNull();
    });

    it('只有轮到的座位有发光指示', () => {
      const { container } = render(<TableView {...props(game)} />);
      expect(container.querySelector('[data-seat="down"]')?.getAttribute('data-turn')).toBe('true');
      expect(container.querySelector('[data-seat="up"]')?.getAttribute('data-turn')).toBeNull();
      expect(screen.getByTestId('dz-turn-down')).toBeTruthy();
      expect(screen.queryByTestId('dz-turn-up')).toBeNull();
      expect(screen.queryByTestId('dz-turn-self')).toBeNull();
    });

    it('轮到我时我的出牌区发光', () => {
      render(<TableView {...props({ ...game, turn: 'self' })} />);
      expect(screen.getByTestId('dz-turn-self')).toBeTruthy();
    });

    it('turn 未知：没有任何发光', () => {
      render(<TableView {...props({ ...game, turn: null })} />);
      expect(document.querySelector('[data-turn]')).toBeNull();
      expect(document.querySelector('[data-testid^="dz-turn-"]')).toBeNull();
    });
  });

  describe('出牌与不出', () => {
    it('各家最近一手画在自己的区域，且从大到小', () => {
      render(<TableView {...props({ played: { self: [5, 5], up: [3, 4, 5], down: [30, 20] } })} />);
      expect(ranksOf(screen.getByTestId('dz-played-cards-up'))).toEqual([5, 4, 3]);
      expect(ranksOf(screen.getByTestId('dz-played-cards-down'))).toEqual([30, 20]);
      expect(ranksOf(screen.getByTestId('dz-played-cards-self'))).toEqual([5, 5]);
    });

    it('没有出牌也没有不出：区域是空的', () => {
      render(<TableView {...props()} />);
      for (const seat of ['up', 'down', 'self']) {
        expect(screen.getByTestId(`dz-played-${seat}`).querySelectorAll('[data-rank]')).toHaveLength(0);
        expect(screen.queryByTestId(`dz-pass-${seat}`)).toBeNull();
      }
    });

    it('不出：显示「不出」，不画牌', () => {
      render(
        <TableView
          {...props({ played: { self: [], up: [8], down: [] }, passed: { self: false, up: true, down: true } })}
        />,
      );
      expect(screen.getByTestId('dz-pass-up').textContent).toBe('不出');
      expect(screen.getByTestId('dz-pass-down').textContent).toBe('不出');
      expect(screen.queryByTestId('dz-pass-self')).toBeNull();
      expect(screen.getByTestId('dz-played-up').querySelectorAll('[data-rank]')).toHaveLength(0);
      expect(screen.getByTestId('dz-played-up').getAttribute('data-passed')).toBe('true');
    });
  });

  describe('记牌器', () => {
    const unseen = { 3: 4, 4: 0, 5: 2, 10: 1, 17: 3, 20: 1, 30: 0 };

    it('15 格按顺序，显示点数字形与剩余数', () => {
      render(<TableView {...props({ unseen })} />);
      const chips = Array.from(screen.getByTestId('dz-unseen').querySelectorAll('[data-rank]'));
      expect(chips.map((chip) => chip.getAttribute('data-rank'))).toEqual(
        ['3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '17', '20', '30'],
      );
      const text = (rank: number): string | null | undefined =>
        screen.getByTestId('dz-unseen').querySelector(`[data-rank="${rank}"]`)?.textContent;
      expect(text(3)).toBe('34');
      expect(text(10)).toBe('101');
      expect(text(17)).toBe('23');
      expect(text(20)).toBe('小1');
      expect(text(30)).toBe('大0');
    });

    it('缺项按 0 处理；0 的格子变暗，非 0 不暗', () => {
      render(<TableView {...props({ unseen })} />);
      const chip = (rank: number): Element => screen.getByTestId('dz-unseen').querySelector(`[data-rank="${rank}"]`)!;
      expect(chip(4).getAttribute('data-unseen')).toBe('0');
      expect(chip(6).getAttribute('data-unseen')).toBe('0');
      expect(chip(4).classList.contains('is-empty')).toBe(true);
      expect(chip(30).classList.contains('is-empty')).toBe(true);
      expect(chip(3).classList.contains('is-empty')).toBe(false);
      expect(chip(3).getAttribute('data-unseen')).toBe('4');
    });

    it('王用珊瑚红样式', () => {
      render(<TableView {...props({ unseen })} />);
      const root = screen.getByTestId('dz-unseen');
      expect(root.querySelector('[data-rank="20"]')?.classList.contains('is-joker')).toBe(true);
      expect(root.querySelector('[data-rank="30"]')?.classList.contains('is-joker')).toBe(true);
      expect(root.querySelector('[data-rank="17"]')?.classList.contains('is-joker')).toBe(false);
    });

    it('没有游戏（null）：格子全暗、不写数量', () => {
      render(<TableView {...props({ unseen: null })} />);
      const chips = screen.getByTestId('dz-unseen').querySelectorAll('[data-rank]');
      expect(chips).toHaveLength(15);
      for (const chip of Array.from(chips)) {
        expect(chip.classList.contains('is-empty')).toBe(true);
        expect(chip.hasAttribute('data-unseen')).toBe(false);
        expect(chip.querySelector('.dz-table-chip-count')).toBeNull();
      }
    });
  });

  describe('无游戏', () => {
    it('remaining 为 null：没有张数环和发光，但手牌/底牌/出牌照常显示', () => {
      render(
        <TableView
          {...props({
            hand: [4, 3],
            bottom: [5, 6, 7],
            played: { self: [9], up: [8], down: [] },
            landlord: 'up',
            turn: 'self',
          })}
        />,
      );
      expect(document.querySelector('[data-testid^="dz-remaining-"]')).toBeNull();
      expect(document.querySelector('[data-turn]')).toBeNull();
      expect(document.querySelector('[data-testid^="dz-turn-"]')).toBeNull();
      expect(ranksOf(hand())).toEqual([4, 3]);
      expect(ranksOf(screen.getByTestId('dz-bottom'))).toEqual([7, 6, 5]);
      expect(ranksOf(screen.getByTestId('dz-played-cards-up'))).toEqual([8]);
      expect(ranksOf(screen.getByTestId('dz-played-cards-self'))).toEqual([9]);
    });
  });

  describe('确定性与稳定性', () => {
    it('同样的 props 渲染出同样的标记；重渲染（新数组、同内容）不改动牌节点', () => {
      const base = props({ hand: [5, 3, 3], advice: [3], bottom: [4, 4, 4] });
      const { container, rerender } = render(<TableView {...base} />);
      const before = container.innerHTML;
      const firstCard = hand().querySelector('[data-rank="5"]');
      rerender(<TableView {...base} hand={[5, 3, 3]} advice={[3]} bottom={[4, 4, 4]} />);
      expect(container.innerHTML).toBe(before);
      expect(hand().querySelector('[data-rank="5"]')).toBe(firstCard);
    });

    it('手牌变化时同点数的牌节点被复用（key 稳定）', () => {
      const { rerender } = render(<TableView {...props({ hand: [5, 3, 3] })} />);
      const five = hand().querySelector('[data-rank="5"]');
      rerender(<TableView {...props({ hand: [5, 3] })} />);
      expect(hand().querySelector('[data-rank="5"]')).toBe(five);
      expect(hand().querySelectorAll('[data-rank="3"]')).toHaveLength(1);
    });
  });
});

describe('TableView 座位交互', () => {
  it('不传回调时不可点、不可拖，也没有 ⇄', () => {
    render(<TableView {...props({ landlord: 'up' })} />);
    expect(screen.queryByRole('button', { name: '交换上家下家' })).toBeNull();
    expect(screen.queryByRole('button', { name: /设为地主/ })).toBeNull();
    expect(document.querySelector('.is-draggable')).toBeNull();
  });

  it('点座位上的地主/农民字样设这个座位为地主；没有牌局时没选过显示「地主?」，选了就显示地主', () => {
    const onChooseLandlord = vi.fn();
    const { rerender } = render(<TableView {...props()} onChooseLandlord={onChooseLandlord} />);
    expect(screen.getByTestId('dz-role-up')).toHaveTextContent('地主?');
    fireEvent.click(screen.getByRole('button', { name: '下家设为地主' }));
    expect(onChooseLandlord).toHaveBeenLastCalledWith('down');
    fireEvent.keyDown(screen.getByRole('button', { name: '我设为地主' }), { key: 'Enter' });
    expect(onChooseLandlord).toHaveBeenLastCalledWith('self');
    rerender(<TableView {...props({ landlord: 'up' })} onChooseLandlord={onChooseLandlord} />);
    expect(screen.getByTestId('dz-role-up')).toHaveTextContent('地主');
    expect(screen.getByTestId('dz-role-down')).toHaveTextContent('农民');
    expect(screen.getByRole('button', { name: '上家设为地主' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('点中间的 ⇄ 或把上家拖到下家上都交换上家下家；拖到「我」或自己身上不交换', () => {
    const onSwapSides = vi.fn();
    render(<TableView {...props()} onSwapSides={onSwapSides} />);
    fireEvent.click(screen.getByRole('button', { name: '交换上家下家' }));
    expect(onSwapSides).toHaveBeenCalledTimes(1);
    const badge = (seat: string): Element => document.querySelector(`[data-seat="${seat}"]`)!;
    fireEvent.pointerDown(badge('up'));
    fireEvent.pointerUp(badge('down'));
    expect(onSwapSides).toHaveBeenCalledTimes(2);
    fireEvent.pointerDown(badge('up'));
    fireEvent.pointerUp(badge('self'));
    fireEvent.pointerDown(badge('up'));
    fireEvent.pointerUp(badge('up'));
    fireEvent.pointerDown(badge('self'));
    fireEvent.pointerUp(badge('down'));
    expect(onSwapSides).toHaveBeenCalledTimes(2);
    expect(badge('up')).toHaveClass('is-draggable');
    expect(badge('self')).not.toHaveClass('is-draggable');
  });
});