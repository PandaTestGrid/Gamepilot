import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { BidStrip } from './BidStrip';
import type { useAssistant } from './use-assistant';

afterEach(cleanup);
const assistant = (hand: number[] | undefined, game: unknown = null) =>
  ({ latest: hand ? { hand } : {}, game }) as unknown as ReturnType<typeof useAssistant>;

const strong = [20, 30, 17, 17, 14, 14, 14, 14, 13, 13, 12, 11, 10, 9, 8, 7, 6];
const weak = [3, 4, 6, 7, 9, 10, 12, 13, 14, 3, 5, 8, 11, 6, 9, 12, 4];

it('发牌后 17 张手牌：显示叫几分和手牌评分', () => {
  const view = render(<BidStrip assistant={assistant(strong)} />);
  expect(screen.getByText('叫 3 分')).toBeInTheDocument();
  expect(screen.getByLabelText('手牌评分')).toHaveTextContent(/^\d+\.\d$/);
  view.rerender(<BidStrip assistant={assistant(weak)} />);
  expect(screen.getByText('不叫')).toBeInTheDocument();
});

it('没有手牌、不是 17 张（地主 20 张、打到一半）或已经有牌局时不显示', () => {
  const none = render(<BidStrip assistant={assistant(undefined)} />);
  expect(none.container).toBeEmptyDOMElement();
  none.rerender(<BidStrip assistant={assistant([...strong, 3, 4, 5])} />);
  expect(none.container).toBeEmptyDOMElement();
  none.rerender(<BidStrip assistant={assistant(strong.slice(0, 10))} />);
  expect(none.container).toBeEmptyDOMElement();
  none.rerender(<BidStrip assistant={assistant(strong, { turn: 'self' })} />);
  expect(none.container).toBeEmptyDOMElement();
});
