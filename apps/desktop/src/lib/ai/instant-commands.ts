/** 本地即时命令：常用的开始/停止/状态指令不再请求模型。 */

export type InstantCommand = 'start' | 'stop' | 'status';

const START =
  /^(?:开始|启动|运行|开始运行|运行当前工作流|开始当前工作流|运行工作流|start|run)(?:吧|一下)?$/i;
const STOP =
  /^(?:停止|停下|停|停止运行|停止工作流|停掉|stop)(?:吧|一下)?$/i;
const STATUS =
  /^(?:状态|运行状态|现在在跑什么|当前状态|status|run status)(?:呢)?$/i;

export function parseInstantCommand(text: string): InstantCommand | null {
  const normalized = text
    .trim()
    .replace(/[。.!！?？]+$/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  if (START.test(normalized)) {
    return 'start';
  }
  if (STOP.test(normalized)) {
    return 'stop';
  }
  if (STATUS.test(normalized)) {
    return 'status';
  }
  return null;
}
