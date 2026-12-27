/**
 * AI 回复的 Markdown 渲染（react-markdown + remark-gfm，默认不渲染原始 HTML）：
 * 代码块 / 行内代码 / 粗体 / 标题 / 列表 / 表格 / 链接。
 */
import {
  createContext,
  type CSSProperties,
  type ReactNode,
  useContext,
} from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const BlockCodeContext = createContext(false);

function Pre({ children }: { readonly children?: ReactNode }): ReactNode {
  return (
    <BlockCodeContext.Provider value={true}>
      <pre className="overflow-x-auto rounded-sm border border-line bg-canvas px-2 py-1.5 font-mono text-[10px] leading-relaxed text-fg">
        {children}
      </pre>
    </BlockCodeContext.Provider>
  );
}

function Code({
  className,
  children,
}: {
  readonly className?: string;
  readonly children?: ReactNode;
}): ReactNode {
  const isBlock = useContext(BlockCodeContext);
  if (isBlock) {
    return <code className={className}>{children}</code>;
  }
  return (
    <code className="rounded bg-raised px-1 py-px font-mono text-[10px] text-brand">
      {children}
    </code>
  );
}

function Link({
  href,
  children,
}: {
  readonly href?: string;
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-brand underline decoration-brand/40 hover:decoration-brand"
    >
      {children}
    </a>
  );
}

function Heading({ children }: { readonly children?: ReactNode }): ReactNode {
  return <p className="pt-0.5 font-semibold text-fg">{children}</p>;
}

function Table({ children }: { readonly children?: ReactNode }): ReactNode {
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full border-collapse text-left text-[10px] leading-relaxed">
        {children}
      </table>
    </div>
  );
}

function TableCell({
  align,
  children,
}: {
  readonly align?: 'left' | 'center' | 'right' | 'justify' | 'char' | null;
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <td
      style={alignStyle(align)}
      className="border-b border-line/60 px-1.5 py-1 align-top"
    >
      {children}
    </td>
  );
}

function TableHeaderCell({
  align,
  children,
}: {
  readonly align?: 'left' | 'center' | 'right' | 'justify' | 'char' | null;
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <th
      style={alignStyle(align)}
      className="whitespace-nowrap border-b border-line px-1.5 py-1 font-semibold text-fg"
    >
      {children}
    </th>
  );
}

type TableAlign = 'left' | 'center' | 'right' | 'justify' | 'char' | null | undefined;

function alignStyle(align: TableAlign): CSSProperties | undefined {
  if (!align || align === 'char') {
    return undefined;
  }
  return { textAlign: align };
}

function Checkbox({
  checked,
  type,
}: {
  readonly checked?: boolean;
  readonly type?: string;
}): ReactNode {
  if (type !== 'checkbox') {
    return null;
  }
  return <input type="checkbox" checked={Boolean(checked)} readOnly className="mr-1 accent-brand" />;
}

const COMPONENTS: Components = {
  pre: Pre,
  code: Code,
  a: Link,
  strong: ({ children }) => (
    <strong className="font-semibold text-fg">{children}</strong>
  ),
  h1: Heading,
  h2: Heading,
  h3: Heading,
  h4: Heading,
  h5: Heading,
  h6: Heading,
  ul: ({ children }) => <ul className="list-disc space-y-0.5 pl-4">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal space-y-0.5 pl-4">{children}</ol>,
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 border-line pl-2">{children}</blockquote>
  ),
  hr: () => <hr className="border-line" />,
  table: Table,
  th: TableHeaderCell,
  td: TableCell,
  del: ({ children }) => <del className="line-through">{children}</del>,
  input: Checkbox,
  img: ({ src, alt }) => <img src={src} alt={alt ?? ''} className="max-w-full rounded-sm" />,
};

const PLAN_COMPONENTS: Components = {
  ...COMPONENTS,
  a: ({ children }) => <span>{children}</span>,
  img: ({ alt }) => alt ? <span>{alt}</span> : null,
};

export function ChatMarkdown({ text, context = 'message' }: {
  readonly text: string;
  readonly context?: 'message' | 'plan';
}): ReactNode {
  if (!text.trim()) {
    return null;
  }
  return (
    <div className="min-w-0 space-y-2 text-body leading-relaxed break-words text-fg">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={context === 'plan' ? PLAN_COMPONENTS : COMPONENTS}
        skipHtml
      >
        {text}
      </Markdown>
    </div>
  );
}
