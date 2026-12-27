import { useState } from 'react';
import { Check, ChevronDown, ChevronRight, CircleAlert, LoaderCircle, Wrench } from 'lucide-react';
import type { AiToolPart } from './aiTypes';
import './ai-panel.css';

const TOOL_LABELS: Record<string, string> = {
  memory_follow_screen: '跟随画面窗口',
  memory_list_modules: '模块列表',
  memory_read: '读取内存',
  memory_write: '写入内存',
  memory_scan_first: '首次扫描',
  memory_scan_next: '再次扫描',
  memory_scan_unknown: '未知初始值快照',
  memory_scan_reset: '清空扫描',
  memory_pointer_scan: '指针扫描',
  memory_aob_scan: '特征码扫描',
  memory_freeze: '冻结数值',
  memory_unfreeze: '解除冻结',
  request_user_action: '等待用户操作',
};

function text(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '';
  }
}

function preview(value: unknown, max = 120): string {
  const raw = text(value).replace(/\s+/g, ' ');
  return raw.length > max ? `${raw.slice(0, max)}…` : raw;
}

export function AiToolCard({ part }: { part: AiToolPart }) {
  const [open, setOpen] = useState(false);
  const label = TOOL_LABELS[part.name] ?? part.name;
  const running = part.status === 'running';
  const resultText = text(part.result);
  const argsText = text(part.arguments);
  const summary = part.error
    ? part.error
    : running
      ? preview(part.arguments ?? {}, 140)
      : resultText
        ? preview(part.result, 140)
        : '';

  return (
    <div className={`ai-tool is-${part.status}`}>
      <button
        type="button"
        className="ai-tool-head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="ai-tool-icon">
          {running ? (
            <LoaderCircle size={13} className="ai-spin" />
          ) : part.status === 'error' ? (
            <CircleAlert size={13} />
          ) : part.status === 'done' ? (
            <Check size={13} />
          ) : (
            <Wrench size={13} />
          )}
        </span>
        <span className="ai-tool-name">{label}</span>
        <span className="ai-tool-state">
          {running ? '执行中' : part.status === 'error' ? '失败' : part.status === 'cancelled' ? '已停止' : '完成'}
        </span>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {!open && summary ? (
        <div className={`ai-tool-summary ${part.status === 'error' ? 'is-error' : ''}`}>{summary}</div>
      ) : null}
      {open ? (
        <div className="ai-tool-body">
          {argsText ? (
            <div className="ai-tool-block">
              <div className="ai-tool-label">参数</div>
              <pre>{argsText}</pre>
            </div>
          ) : null}
          {part.error ? (
            <div className="ai-tool-block is-error">
              <div className="ai-tool-label">错误</div>
              <pre>{part.error}</pre>
            </div>
          ) : null}
          {resultText && part.status !== 'error' ? (
            <div className="ai-tool-block">
              <div className="ai-tool-label">结果</div>
              <pre>{resultText}</pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
