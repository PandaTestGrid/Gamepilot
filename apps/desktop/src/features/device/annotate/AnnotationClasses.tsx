import { useState, type ReactNode } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';

import { PANEL_HEADER, PANEL_ICON, PANEL_TITLE } from '@/features/device/controls/panel-styles';
import { cn } from '@/lib/utils';

/**
 * 类别 = 文件夹：每个类别下面挂它自己的样本（同「工作区 › 工作流」）。
 * 头部：标题 + 图标操作（搜索 / 添加）；行：色点 + 名称 + 样本数，编辑操作悬停才出现。
 */
export function AnnotationClasses({
  current,
  classes,
  onChange,
  fallbackLabel = '',
  renderCategoryContent,
  categoryHasContent,
  onRenameCategory,
  onSelectCategory,
  categoryCount,
  categoryEnabled,
  onToggleCategory,
  categoryColor,
  onDeleteCategory,
  listLabel = '标注类别',
  defaultExpandAll = false,
  compactChildren = false,
}: {
  readonly current: string;
  readonly defaultExpandAll?: boolean;
  readonly compactChildren?: boolean;
  readonly classes: readonly string[];
  readonly onChange: (name: string) => void;
  readonly fallbackLabel?: string;
  /** 每个类别文件夹里的内容（样本行）；没有就不显示箭头。 */
  readonly renderCategoryContent?: (name: string) => ReactNode;
  /** 该类别里是否真的有样本（决定箭头和有内容时禁止删类别）。 */
  readonly categoryHasContent?: (name: string) => boolean;
  /** 重命名整个类别（样本没有单独名字）。 */
  readonly onRenameCategory?: (from: string, to: string) => void;
  /** 切换类别时清掉画面上被选中的框，避免选中样式一直挂着。 */
  readonly onSelectCategory?: (name: string) => void;
  /** 类别里有多少样本 / 是否在使用（眼睛图标）。 */
  readonly categoryCount?: (name: string) => number;
  readonly categoryEnabled?: (name: string) => boolean;
  readonly onToggleCategory?: (name: string) => void;
  /** 类别颜色（与画面上的框同色）。 */
  readonly categoryColor?: (name: string) => string | undefined;
  /**
   * 删除整个类别（连同里面的框）。给了它，类别里有内容也允许删；
   * 没给（纯展示场景）仍然只允许删空类别。
   */
  readonly onDeleteCategory?: (name: string) => void;
  /** 类别列表的无障碍名称；同一页面有多份类别列表时用来区分。 */
  readonly listLabel?: string;
}) {
  const [added, setAdded] = useState<string[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  /** 有内容的类别删除前先确认（会连里面的框一起删）。 */
  const [deleting, setDeleting] = useState<string | null>(null);
  /** null = 跟随选中项（默认只展开当前类别） */
  const [openRows, setOpenRows] = useState<string[] | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const options = [...new Set([...classes, ...added].map((name) => name.trim()).filter(Boolean))]
    // 删过的类别如果又有了框（画框 / 采纳检测），必须重新显示，否则框「不知道存哪了」
    .filter((name) => !removed.includes(name) || (categoryHasContent?.(name) ?? false));
  /** 选中项不一定还在（改了识别器名、旧草稿的类别名）：空且不在列表里的不给它凭空造一个文件夹。 */
  const currentName = current.trim();
  if (currentName && !options.includes(currentName) && (categoryHasContent?.(currentName) ?? false)) {
    options.push(currentName);
  }
  const selected = current.trim() || fallbackLabel;
  const keyword = query.trim().toLowerCase();
  const visible = keyword ? options.filter((name) => name.toLowerCase().includes(keyword)) : options;
  const commitRename = (from: string): void => {
    const next = renameDraft.trim();
    if (!next || next === from) {
      setRenaming(null);
      return;
    }
    onRenameCategory?.(from, next);
    // 改名 = 旧名消失、新名出现；旧名即使还在 props（如识别器名）里也不能留下
    setRemoved((values) => [...values.filter((value) => value !== next), from]);
    setAdded((values) => [...values.filter((value) => value !== from), next]);
    onChange(next);
    setOpenRows((rows) => {
      const list = rows ?? options.filter((item) => defaultExpandAll || item === selected);
      return [...list.filter((item) => item !== from), next];
    });
    setRenaming(null);
  };
  const isOpen = (name: string): boolean => (openRows ? openRows.includes(name) : defaultExpandAll || name === selected);
  const toggleRow = (name: string): void => {
    setOpenRows((rows) => {
      const list = rows ?? options.filter((item) => defaultExpandAll || item === selected);
      return list.includes(name) ? list.filter((item) => item !== name) : [...list, name];
    });
  };
  const add = (): void => {
    const name = draft.trim();
    if (!name) return;
    setAdded((values) => (values.includes(name) ? values : [...values, name]));
    setRemoved((values) => values.filter((value) => value !== name));
    onChange(name);
    setDraft('');
    setAdding(false);
  };
  const cancelAdd = (): void => {
    setDraft('');
    setAdding(false);
  };
  const iconButton = PANEL_ICON;

  return (
    <section aria-label="类别" className="flex min-w-0 flex-col">
      <div className={PANEL_HEADER}>
        <h3 className={PANEL_TITLE}>类别</h3>
        <button
          type="button"
          aria-label="搜索类别"
          title="搜索类别"
          aria-pressed={searchOpen}
          onClick={() => setSearchOpen((value) => !value)}
          className={cn(iconButton, searchOpen && 'bg-active text-fg')}
        >
          <Search className="size-3.5" strokeWidth={1.75} />
        </button>
        <button
          type="button"
          aria-label="添加类别"
          title="添加类别"
          data-testid="yolo-class-add"
          aria-pressed={adding}
          onClick={() => setAdding(true)}
          className={cn(iconButton, adding && 'bg-active text-fg')}
        >
          <Plus className="size-3.5" strokeWidth={1.75} />
        </button>
      </div>

      {searchOpen ? (
        <div className="border-b border-line px-2 py-1">
          <input
            autoFocus
            aria-label="搜索类别关键字"
            value={query}
            spellCheck={false}
            placeholder="搜索类别"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setQuery('');
                setSearchOpen(false);
              }
            }}
            className="h-6 w-full rounded-sm border border-line bg-canvas px-2 text-badge text-fg placeholder:text-faint focus:border-brand focus:outline-none"
          />
        </div>
      ) : null}

      {adding ? (
        <div className="flex items-center gap-1 border-b border-line px-2 py-1">
          <input
            autoFocus
            aria-label="新类别"
            value={draft}
            autoComplete="off"
            placeholder="类别名"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                add();
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                cancelAdd();
              }
            }}
            className="h-6 min-w-0 flex-1 rounded-sm border border-brand bg-canvas px-2 text-badge text-fg placeholder:text-faint focus:outline-none"
          />
          <button
            type="button"
            aria-label="确认添加类别"
            disabled={!draft.trim()}
            onClick={add}
            className="grid size-6 shrink-0 place-items-center rounded-sm bg-brand text-[#0b0d12] hover:opacity-90 disabled:opacity-40"
          >
            <Check className="size-3.5" strokeWidth={2} />
          </button>
          <button type="button" aria-label="取消添加类别" onClick={cancelAdd} className={iconButton}>
            <X className="size-3.5" strokeWidth={1.75} />
          </button>
        </div>
      ) : null}

      <div
        role="listbox"
        aria-label={listLabel}
        className="flex min-w-0 flex-col py-0.5"
      >
        {visible.map((name) => {
          const hasContent = categoryHasContent?.(name) ?? false;
          const open = isOpen(name);
          const active = selected === name;
          const count = categoryCount?.(name) ?? 0;
          const enabled = categoryEnabled?.(name) ?? true;
          const color = categoryColor?.(name);
          return (
            <div key={name} className="min-w-0">
              <div
                className={cn(
                  'group flex h-[26px] min-w-0 items-center gap-1.5 pl-2 pr-1',
                  active ? 'bg-active' : 'hover:bg-raised',
                )}
              >
                {hasContent ? (
                  <button
                    type="button"
                    aria-label={`${open ? '收起' : '展开'}类别 ${name}`}
                    aria-expanded={open}
                    onClick={() => toggleRow(name)}
                    className="grid size-3 shrink-0 place-items-center text-faint hover:text-fg"
                  >
                    {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                  </button>
                ) : (
                  <ChevronRight aria-hidden className="size-3 shrink-0 text-faint opacity-40" />
                )}
                {hasContent && open ? (
                  <FolderOpen
                    aria-hidden
                    className="size-3.5 shrink-0 text-faint"
                    style={color ? { color } : undefined}
                  />
                ) : (
                  <Folder
                    aria-hidden
                    className="size-3.5 shrink-0 text-faint"
                    style={color ? { color } : undefined}
                  />
                )}
                {renaming === name ? (
                  <>
                    <input
                      autoFocus
                      aria-label={`新名称 ${name}`}
                      value={renameDraft}
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          commitRename(name);
                        }
                        if (event.key === 'Escape') {
                          event.preventDefault();
                          event.stopPropagation();
                          setRenaming(null);
                        }
                      }}
                      className="ml-1 h-[22px] min-w-0 flex-1 rounded-sm border border-brand bg-canvas px-1.5 text-badge text-fg focus:outline-none"
                    />
                    <button
                      type="button"
                      aria-label="确认重命名类别"
                      onClick={() => commitRename(name)}
                      disabled={!renameDraft.trim()}
                      className="grid size-6 shrink-0 place-items-center rounded-sm text-brand hover:bg-raised disabled:opacity-30"
                    >
                      <Check className="size-3.5" />
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      role="option"
                      aria-selected={active}
                      onClick={() => {
                        onChange(name);
                        onSelectCategory?.(name);
                      }}
                      className={cn(
                        'flex h-full min-w-0 flex-1 items-center gap-2 text-left text-badge focus-visible:outline-1 focus-visible:outline-brand',
                        'text-fg',
                        !enabled && count > 0 && 'text-faint line-through decoration-faint',
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{name}</span>
                      {count > 0 ? (
                        <span aria-hidden className="shrink-0 tabular-nums text-faint group-hover:hidden">
                          {count}
                        </span>
                      ) : null}
                    </button>
                    <span className="flex shrink-0 items-center">
                      {count > 0 ? (
                        <button
                          type="button"
                          aria-label={`${enabled ? '停用' : '启用'}类别 ${name}`}
                          title={enabled ? '停用这个类别的样本' : '启用这个类别的样本'}
                          aria-pressed={enabled}
                          onClick={() => onToggleCategory?.(name)}
                          className={cn(
                            'grid size-5 place-items-center rounded-sm hover:bg-raised hover:text-fg',
                            enabled
                              ? 'text-dim opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                              : 'text-pending',
                          )}
                        >
                          {enabled ? (
                            <Eye className="size-3.5" strokeWidth={1.75} />
                          ) : (
                            <EyeOff className="size-3.5" strokeWidth={1.75} />
                          )}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        aria-label={`重命名类别 ${name}`}
                        title="重命名"
                        onClick={() => {
                          setRenameDraft(name);
                          setRenaming(name);
                        }}
                        className="grid size-5 place-items-center rounded-sm text-faint opacity-0 hover:bg-raised hover:text-fg group-hover:opacity-100 focus-visible:opacity-100"
                      >
                        <Pencil className="size-3" strokeWidth={1.75} />
                      </button>
                      {deleting === name ? (
                        <>
                          <span className="shrink-0 text-[10px] text-failed">
                            删 {categoryCount?.(name) ?? 0} 个？
                          </span>
                          <button
                            type="button"
                            aria-label={`确认删除类别 ${name}`}
                            title="确认删除（含里面的框）"
                            onClick={() => {
                              onDeleteCategory?.(name);
                              setDeleting(null);
                              setAdded((values) => values.filter((value) => value !== name));
                              if (selected === name) onChange(options.find((value) => value !== name) ?? '');
                            }}
                            className="grid size-5 place-items-center rounded-sm text-failed hover:bg-failed/20"
                          >
                            <Check className="size-3" strokeWidth={2.25} />
                          </button>
                          <button
                            type="button"
                            aria-label={`取消删除类别 ${name}`}
                            title="取消"
                            onClick={() => setDeleting(null)}
                            className="grid size-5 place-items-center rounded-sm text-dim hover:bg-raised hover:text-fg"
                          >
                            <X className="size-3" strokeWidth={2} />
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          aria-label={`删除类别 ${name}`}
                          title={
                            hasContent
                              ? onDeleteCategory
                                ? '删除类别（连同里面的框）'
                                : '先删掉这个类别里的样本'
                              : '删除类别'
                          }
                          disabled={hasContent && !onDeleteCategory}
                          onClick={() => {
                            if (hasContent && onDeleteCategory) {
                              setDeleting(name);
                              return;
                            }
                            setRemoved((values) => [...values, name]);
                            setAdded((values) => values.filter((value) => value !== name));
                            if (selected === name) onChange(options.find((value) => value !== name) ?? '');
                          }}
                          className="grid size-5 place-items-center rounded-sm text-faint opacity-0 hover:bg-raised hover:text-failed group-hover:opacity-100 focus-visible:opacity-100 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-faint disabled:group-hover:opacity-30"
                        >
                          <Trash2 className="size-3" strokeWidth={1.75} />
                        </button>
                      )}
                    </span>
                  </>
                )}
              </div>
              {hasContent && open && renderCategoryContent ? (
                <div className={compactChildren ? 'min-w-0 py-1' : 'min-w-0 py-1.5 pl-7 pr-2'}>{renderCategoryContent(name)}</div>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
