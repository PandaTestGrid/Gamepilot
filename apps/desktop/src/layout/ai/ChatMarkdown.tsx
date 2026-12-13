/**
 * AI 回复的轻量 Markdown 渲染（不引第三方，够用且不会 XSS）：
 * 代码块 / 行内代码 / 粗体 / 标题 / 列表 / 链接。
 */
import { type ReactNode, useMemo } from 'react';

interface Block {
  kind: 'code' | 'heading' | 'list' | 'text';
  language?: string;
  text: string;
  items?: string[];
}

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const fence = /^```(\w*)\s*$/.exec(line);
    if (fence) {
      const language = fence[1] || '';
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i] ?? '')) {
        code.push(lines[i] ?? '');
        i += 1;
      }
      i += 1;
      blocks.push({ kind: 'code', language, text: code.join('\n') });
      continue;
    }
    if (/^\s*$/.test(line)) {
      i += 1;
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ kind: 'heading', text: heading[2] ?? '' });
      i += 1;
      continue;
    }
    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i] ?? '')) {
        items.push((lines[i] ?? '').replace(/^\s*([-*+]|\d+\.)\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'list', text: '', items });
      continue;
    }
    const paragraph: string[] = [];
    while (i < lines.length && !/^\s*$/.test(lines[i] ?? '') && !/^```/.test(lines[i] ?? '')) {
      paragraph.push(lines[i] ?? '');
      i += 1;
    }
    blocks.push({ kind: 'text', text: paragraph.join('\n') });
  }
  return blocks;
}

const INLINE_RE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(INLINE_RE)) {
    const start = match.index ?? 0;
    if (start > last) {
      nodes.push(text.slice(last, start));
    }
    const token = match[0];
    const key = `${keyPrefix}-${index++}`;
    if (token.startsWith('**')) {
      nodes.push(
        <strong key={key} className="font-semibold text-fg">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('`')) {
      nodes.push(
        <code key={key} className="rounded bg-raised px-1 py-px font-mono text-[10px] text-brand">
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (link) {
        nodes.push(
          <a
            key={key}
            href={link[2]}
            target="_blank"
            rel="noreferrer"
            className="text-brand underline decoration-brand/40 hover:decoration-brand"
          >
            {link[1]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    }
    last = start + token.length;
  }
  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes;
}

export function ChatMarkdown({ text }: { readonly text: string }): ReactNode {
  const blocks = useMemo(() => parseBlocks(text), [text]);
  if (!text.trim()) {
    return null;
  }
  return (
    <div className="space-y-1.5 text-[11px] leading-relaxed text-dim">
      {blocks.map((block, blockIndex) => {
        if (block.kind === 'code') {
          return (
            <pre
              key={blockIndex}
              className="overflow-x-auto rounded-sm border border-line bg-canvas px-2 py-1.5 font-mono text-[10px] leading-relaxed text-fg"
            >
              <code>{block.text}</code>
            </pre>
          );
        }
        if (block.kind === 'heading') {
          return (
            <p key={blockIndex} className="pt-0.5 font-semibold text-fg">
              {renderInline(block.text, `h${blockIndex}`)}
            </p>
          );
        }
        if (block.kind === 'list') {
          return (
            <ul key={blockIndex} className="list-disc space-y-0.5 pl-4">
              {(block.items ?? []).map((item, itemIndex) => (
                <li key={itemIndex}>{renderInline(item, `l${blockIndex}-${itemIndex}`)}</li>
              ))}
            </ul>
          );
        }
        return (
          <p key={blockIndex} className="whitespace-pre-wrap">
            {renderInline(block.text, `t${blockIndex}`)}
          </p>
        );
      })}
    </div>
  );
}
