import { seatNames, type Seat } from './sdk';

/** game-state 给建议时的拒绝原因是英文，界面上换成中文。 */
export function adviceReasonText(reason: string, turn: Seat | null | undefined): string {
  switch (reason) {
    case 'not our turn':
      return turn ? `还没轮到你出牌，当前轮到${seatNames[turn]}` : '还没轮到你出牌';
    case 'game is over':
      return '本局已结束，请点「新牌局」';
    case 'unresolved observations require confirmation or correction':
      return '画面和牌局记录暂时对不上，请稍等片刻再试';
    case 'own hand is not verified':
      return '我的手牌还没核对，请点「新牌局」重新读牌';
    default:
      return reason;
  }
}
