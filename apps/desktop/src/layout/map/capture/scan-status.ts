import type { NavScanStatus } from '@/lib/rpc/nav';
/** Source health takes precedence over progress; algorithm errors stay in the alert. */
export function scanStatusLabel(status: NavScanStatus | null | undefined): string {
  if (status?.state === 'buffer-overflow') return '采集缓存已满';
  if (status?.paused) return '已暂停';
  if (status?.sourceState === 'disconnected') return '设备已断开';
  if (status?.sourceState === 'error') return '画面获取失败';
  if (status?.sourceState === 'stale') return '画面停更';
  if (status?.active === false) return status.state === 'limit' ? '已达上限' : '已停止';
  if (status?.state === 'waiting-display') return '等待画面显示';
  if (status?.state === 'matching') return '正在匹配';
  if (!status?.placed) return '等待首帧';
  if (status.lastOutcome === 'waiting-content') return '等待可定位内容';
  if (status.lastOutcome === 'unaligned') return '等待重新对齐';
  if (status.sourceState === 'waiting' || status.lastOutcome === 'waiting-frame') return '等待新画面';
  if (status.lastOutcome === 'unchanged') return '画面无位移';
  if (status.lastOutcome === 'placed') return '已更新拼接';
  return '采集中';
}
