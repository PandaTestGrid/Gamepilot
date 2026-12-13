import { ScanSearch } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { exampleThumbnailStyle } from '@/lib/recognizer/yolo-example-thumbnail';
import { getYoloExamplesRevision, subscribeYoloExamples } from '@/lib/recognizer/yolo-example-revision';
import { recognizerDetail, type YoloExamplePayload } from '@/lib/rpc';

export interface YoloExampleGalleryProps {
  deviceId: string;
  label: string;
  examplesCount?: number;
  /** 编辑保存后递增；即使示例数量不变也会重新读取。不要传实时识别分数。 */
  revision?: number | string;
  /** 节点内最多显示三张，完整侧栏保持全部标记图片。 */
  compact?: boolean;
  /** 完整模式仅图片区滚动，不裁掉外部类别说明。 */
  maxHeight?: number;
  emptyHint?: string;
  /** 选择器磁贴内只渲染首张裁剪图/文字，不嵌套交互按钮或块元素。 */
  presentation?: 'gallery' | 'tile';
  tileSize?: number;
  /** 固定类别模型的类别名：无示例的磁贴里用来撑住缩略图区（不是提示文案）。 */
  classes?: readonly string[];
}

type GalleryState =
  | { key: string; status: 'loading' }
  | { key: string; status: 'ready'; examples: readonly YoloExamplePayload[] }
  | { key: string; status: 'error' };

// 折叠会卸载素材行：保留少量成功结果，正在读取的行共享同一个请求。
// 仅缓存 examples，不保留 detail 中与此预览无关的参数；失败不缓存，以便重试。
const MAX_CACHED_GALLERIES = 32;
const examplesCache = new Map<string, readonly YoloExamplePayload[]>();
const inflight = new Map<string, Promise<readonly YoloExamplePayload[]>>();

function loadExamples(key: string, deviceId: string, label: string) {
  const cached = examplesCache.get(key);
  if (cached) return Promise.resolve(cached);
  const pending = inflight.get(key);
  if (pending) return pending;

  const request = recognizerDetail(deviceId, label)
    .then(({ examples = [] }) => {
      examplesCache.set(key, examples);
      if (examplesCache.size > MAX_CACHED_GALLERIES) {
        const oldestKey = examplesCache.keys().next().value;
        if (oldestKey !== undefined) examplesCache.delete(oldestKey);
      }
      return examples;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, request);
  return request;
}

/** 素材区 AI 识别器的所有标记图片，仅展示标记范围，不展示整个参考帧。 */
export function YoloExampleGallery({
  deviceId,
  label,
  examplesCount,
  revision,
  compact = false,
  maxHeight,
  emptyHint = '暂无标记图片',
  presentation = 'gallery',
  tileSize = 40,
  classes = [],
}: YoloExampleGalleryProps) {
  const sharedRevision = useSyncExternalStore(subscribeYoloExamples, () => getYoloExamplesRevision(label));
  // 只依赖素材身份/版本：父组件每帧更新 score 不会重新读取。
  // 共享版本隔离旧 inflight；旧响应只会写入旧 key，不能污染新素材。
  const key = JSON.stringify([deviceId, label, examplesCount ?? null, revision ?? null, sharedRevision]);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<GalleryState>({ key, status: 'loading' });

  useEffect(() => {
    let active = true;
    void loadExamples(key, deviceId, label).then(
      (examples) => {
        if (active) setState({ key, status: 'ready', examples });
      },
      () => {
        if (active) setState({ key, status: 'error' });
      },
    );
    return () => {
      active = false;
    };
  }, [key, deviceId, label, attempt]);

  // props 改变时旧 state 不能闪现到新的素材行；卸载后的旧请求也不能更新它。
  const cached = examplesCache.get(key);
  const current: GalleryState = cached
    ? { key, status: 'ready', examples: cached }
    : state.key === key
      ? state
      : { key, status: 'loading' };

  if (presentation === 'tile') {
    if (current.status === 'ready' && current.examples.length === 0) {
      // 无示例的 AI 磁贴：用占位图标撑住缩略图区，不再铺一行「暂无标记图片」文字；
      // 固定类别模型把类别名带出来，避免整块看起来是空的。
      const names = [...new Set(classes.map((name) => name.trim()).filter(Boolean))];
      const caption =
        names.length > 2 ? `${names.slice(0, 2).join(' · ')} +${names.length - 2}` : names.join(' · ');
      return (
        <span
          role="img"
          aria-label={emptyHint}
          title={names.length ? names.join(' / ') : emptyHint}
          className="flex size-full flex-col items-center justify-center gap-1 px-1.5"
        >
          <span className="flex size-7 items-center justify-center rounded-sm border border-dashed border-line bg-raised/30">
            <ScanSearch className="size-3.5 text-faint" strokeWidth={1.5} />
          </span>
          {caption ? (
            <span className="line-clamp-2 text-center text-[9px] leading-[11px] text-dim">{caption}</span>
          ) : null}
        </span>
      );
    }
    if (current.status !== 'ready') {
      const message = current.status === 'loading' ? '加载图片…' : '图片加载失败';
      return (
        <span
          role={current.status === 'loading' ? 'status' : undefined}
          className="px-1 text-center text-[10px] leading-tight text-dim"
          title={current.status === 'error' ? '关闭后重新打开选择器以重试' : undefined}
        >
          {message}
        </span>
      );
    }
    const examples = current.examples;
    const size = examples.length === 1 ? tileSize : Math.floor((tileSize - 2) / 2);
    return (
      <span
        className="relative grid shrink-0 gap-0.5"
        style={{
          width: tileSize,
          height: tileSize,
          gridTemplateColumns: examples.length === 1 ? '1fr' : '1fr 1fr',
        }}
        title={examples.map((example) => example.label || label).join('、')}
      >
        {examples.slice(0, 4).map((example, index) => (
          <span
            key={index}
            role="img"
            aria-label={`${example.label || label} · 标记图片 ${index + 1}`}
            className="block overflow-hidden"
            style={{
              width: size,
              height: size,
              ...exampleThumbnailStyle(example.image, example.rect, example.width, example.height, size),
            }}
          />
        ))}
        {examples.length > 1 ? (
          <span className="absolute bottom-0 right-0 bg-panel px-0.5 text-[9px] text-fg">
            {examples.length} 张
          </span>
        ) : null}
      </span>
    );
  }

  if (current.status === 'loading') {
    return (
      <p role="status" className="py-1 text-[11px] text-dim">
        加载标记图片…
      </p>
    );
  }
  if (current.status === 'error') {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 py-1 text-[11px]">
        <span className="text-failed">标记图片加载失败</span>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            setState({ key, status: 'loading' });
            setAttempt((value) => value + 1);
          }}
          className="nodrag nopan rounded-sm px-1 text-brand underline underline-offset-2 hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          重试
        </button>
      </div>
    );
  }
  if (current.examples.length === 0) {
    return <p className="py-1 text-[11px] text-dim">{emptyHint}</p>;
  }

  const visibleExamples = compact ? current.examples.slice(0, 3) : current.examples;

  return (
    <div className="min-w-0 space-y-1">
      <ul
        aria-label={`${label} 的标记图片`}
        className="nodrag nopan nowheel flex min-w-0 flex-wrap gap-1.5 overflow-y-auto"
        style={!compact && maxHeight ? { maxHeight } : undefined}
      >
        {visibleExamples.map((example, index) => (
          <li
            key={index}
            className="shrink-0 overflow-hidden rounded-sm border-2 border-line bg-canvas"
            title={`${example.label || label} · 标记图片 ${index + 1}`}
          >
            <span
              role="img"
              aria-label={`${example.label || label} · 标记图片 ${index + 1}`}
              className="block size-10"
              style={exampleThumbnailStyle(example.image, example.rect, example.width, example.height)}
            />
            <span className="block max-w-20 truncate px-1 py-0.5 text-[10px] text-dim">
              {example.label || label}
            </span>
          </li>
        ))}
      </ul>
      {compact && <p className="text-[10px] text-dim">共 {current.examples.length} 张标记图片</p>}
    </div>
  );
}
