/** 「样本」页签的检测配置：识别器名/类别、检测参数、模型与环境。标注数据集页签不渲染它。 */
import { Crop, Download, FolderPlus, X } from 'lucide-react';
import { type ReactNode } from 'react';

import { PanelDisclosure } from '@/features/device/controls/panel-styles';
import { YoloRoiPreview } from '@/features/device/yolo/YoloRoiPreview';
import { YoloDetectionClasses } from './YoloDetectionClasses';
import type { YoloSettingsPanelProps } from '@/features/device/yolo/YoloSettingsPanel';
import { messageOf } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { Select } from '@/ui/controls';

const IMGSZ_OPTIONS = [480, 640, 960, 1280] as const;
const TILE_OPTIONS = [480, 640, 960] as const;

export function Section({
  title,
  action,
  hint,
  children,
}: {
  title: string;
  action?: ReactNode;
  hint?: string;
  children: ReactNode;
}): ReactNode {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex min-h-5 items-center justify-between gap-2">
        <h3 title={hint} className="text-badge font-medium text-dim">
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** 参数行：左边标签、右边控件。 */
function Row({ label, title, children }: { label: string; title?: string; children: ReactNode }): ReactNode {
  return (
    <div className="flex items-center justify-between gap-2 text-badge">
      <span className="shrink-0 text-faint" title={title}>
        {label}
      </span>
      {children}
    </div>
  );
}

export function YoloDetectConfig({
  props,
  onOpenSelector,
}: {
  readonly props: YoloSettingsPanelProps;
  readonly onOpenSelector: () => void;
}): ReactNode {
  const {
    annotationMode = false,
    isEditMode,
    label,
    setLabelOverride,
    modelDetail,
    setMarks,
    markLabel,
    setMarkLabel,
    conf,
    setConf,
    iou,
    setIou,
    imgsz,
    setImgsz,
    tile,
    setTile,
    tileSize,
    setTileSize,
    search,
    setSearch,
    roi,
    setRoi,
    roiResolution,
    onStartRoi,
    roiModeActive,
    modelBusy,
    running,
    modelInfo,
    switchModel,
    addModel,
    deviceChip,
    modelNote,
    modelUnavailable,
    ready,
    status,
    installFromFile,
    checkingComponent,
    installing,
    loading,
    progress,
    stage,
    install,
    error,
    refresh,
    modelType,
    modelRegistered,
    runtimeCheck,
  } = props;
  const detectMode = modelType === 'fixed';
  const modelUnregistered = modelType === '' && !modelRegistered;
  const nameField = (
    <input
      data-testid="yolo-label"
      aria-label="识别器名称"
      autoFocus
      value={label}
      title={isEditMode ? '改名会一起更新引用它的模块' : undefined}
      onChange={(event) => {
        const next = event.target.value;
        const previous = label;
        setLabelOverride(next);
        // 只改仍等于旧识别器名的框：用户单独设过的类别（同图多类）不能被洗掉
        setMarks((current) =>
          current.map((item) => (item.label === previous ? { ...item, label: next } : item)),
        );
        // 当前类别正在用旧识别器名：跟着改名，否则新框会落进一个已经没了的类别
        if ((markLabel.trim() || previous) === previous) setMarkLabel(next);
      }}
      placeholder="例如：精英怪"
      className="h-6 w-full rounded-sm border border-line bg-canvas px-2 text-body text-fg focus:border-brand focus:outline-none disabled:opacity-60"
    />
  );
  return (
    <>
      {!annotationMode ? (
        <div className="border-b border-line p-2">
          <Section
            title={detectMode ? '识别器名称' : '检测类别'}
            hint={
              detectMode
                ? isEditMode
                  ? '改名会一起更新引用它的模块；留原名则只改参数。'
                  : undefined
                : modelUnregistered
                  ? undefined
                  : isEditMode
                    ? '改名会一起更新引用它的模块；留原名则只改参数。'
                    : '保存后的识别器名；也是新示例的默认标签。'
            }
          >
            {modelUnregistered ? (
              <p data-testid="yolo-model-unregistered-state" className="text-badge text-pending">
                模型未登记
              </p>
            ) : (
              <>
                {nameField}
                {detectMode ? (
                  <div className="mt-2 flex min-w-0 flex-col gap-1.5">
                    <span className="text-badge text-faint">检测类别</span>
                    <YoloDetectionClasses
                      classes={modelDetail?.classes ?? []}
                      selected={props.detectionClasses ?? modelDetail?.classes ?? []}
                      onChange={props.onDetectionClassesChange}
                      disabled={modelBusy}
                    />
                  </div>
                ) : null}
              </>
            )}
            {!modelUnregistered && !isEditMode && label.trim().length === 0 ? (
              <p className="text-badge text-pending">名字不能为空</p>
            ) : null}
          </Section>
        </div>
      ) : null}

      <PanelDisclosure title="检测参数" hidden={!annotationMode} open>
        <div className="flex flex-col gap-3">
          <div>
            <label className="flex min-w-0 flex-col gap-1">
              <span className="flex items-center justify-between gap-1 text-badge text-faint">
                <span>置信度</span>
                <span className="tabular-nums text-dim">{conf.toFixed(2)}</span>
              </span>
              <input
                type="range"
                aria-label="置信度阈值"
                min={0.05}
                max={1}
                step={0.01}
                value={conf}
                onChange={(event) => setConf(Number(event.target.value))}
                className="h-1 w-full accent-[var(--brand)]"
              />
            </label>
          </div>
          <details className="min-w-0" open>
            <summary className="cursor-pointer py-1 text-badge text-dim">高级参数</summary>
            <div className="flex flex-col gap-3 pt-2">
              <label className="flex min-w-0 flex-col gap-1">
                <span className="flex items-center justify-between gap-1 text-badge text-faint">
                  <span title="仅影响本窗口试识别，保存后流程使用引擎默认去重参数">预览去重 IoU</span>
                  <span className="tabular-nums text-dim">{iou.toFixed(2)}</span>
                </span>
                <input
                  type="range"
                  aria-label="NMS IoU"
                  min={0.1}
                  max={0.9}
                  step={0.01}
                  value={iou}
                  onChange={(event) => setIou(Number(event.target.value))}
                  className="h-1 w-full accent-[var(--brand)]"
                />
              </label>

              <Row label="推荐分辨率" title="检测前把画面缩放到这个尺寸；越小越快，小目标用大尺寸">
                <Select
                  aria-label="推荐分辨率"
                  value={imgsz}
                  onChange={(event) => setImgsz(Number(event.target.value))}
                  className="w-[132px]"
                >
                  {IMGSZ_OPTIONS.map((size) => (
                    <option key={size} value={size}>
                      {size}（{size === 480 ? '最快' : size === 640 ? '快' : size === 960 ? '均衡' : '小目标'}
                      ）
                    </option>
                  ))}
                </Select>
              </Row>

              <div className="flex items-center justify-between gap-2 text-badge">
                <label
                  className="flex shrink-0 items-center gap-1.5 text-faint"
                  title={
                    tile ? '画面切块分别检测，适合小目标；CPU 上会明显变慢' : '画面切块分别检测，适合小目标'
                  }
                >
                  <input
                    type="checkbox"
                    checked={tile}
                    onChange={(event) => setTile(event.target.checked)}
                    className="size-3.5 accent-[var(--brand)]"
                  />
                  分块检测
                </label>
                <Select
                  aria-label="分块大小"
                  value={tileSize}
                  title={tile ? '每块推理时的缩放尺寸' : '勾选「分块检测」后才能选块大小'}
                  disabled={!tile}
                  onChange={(event) => setTileSize(Number(event.target.value))}
                  className="w-[112px]"
                >
                  {TILE_OPTIONS.map((size) => (
                    <option key={size} value={size}>
                      块 {size}
                    </option>
                  ))}
                </Select>
              </div>

              <div className="flex items-center justify-between gap-2 text-badge">
                <span
                  className="shrink-0 text-faint"
                  title="有独立搜索区域时可限定范围；未设置时仍搜索全屏。标记图片的框不是搜索区域。流程中的搜索范围由步骤单独设置。"
                >
                  搜索范围
                </span>
                <span className="flex overflow-hidden rounded-sm border border-line">
                  {(
                    [
                      ['region', '默认区域'],
                      ['full', '全屏'],
                    ] as const
                  ).map(([value, text]) => (
                    <button
                      key={value}
                      type="button"
                      data-testid={`yolo-search-${value}`}
                      aria-pressed={search === value}
                      onClick={() => setSearch(value)}
                      className={cn(
                        'h-6 px-2.5 text-badge',
                        search === value ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg',
                      )}
                    >
                      {text}
                    </button>
                  ))}
                </span>
              </div>

              {search === 'full' ? (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 text-badge text-dim"
                  title="ROI 当前不参与搜索；切回默认区域后，已保存的 ROI 会继续生效。"
                >
                  <span>全屏搜索</span>
                  {roi ? (
                    <button
                      type="button"
                      data-testid="yolo-roi-use"
                      onClick={() => setSearch('region')}
                      className="h-6 rounded-sm border border-brand/50 px-2 text-badge text-brand hover:bg-brand/10"
                    >
                      切回默认区域并使用 ROI
                    </button>
                  ) : null}
                </div>
              ) : (
                <>
                  {/* ROI：矢量示意 + 就地按钮（不用先切工具栏模式也知道在哪、怎么改） */}
                  <YoloRoiPreview roi={roi} resolution={roiResolution} />

                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      data-testid="yolo-roi-mark"
                      data-capture-keep
                      aria-pressed={roiModeActive}
                      title="到画面上拖一个框，限定 AI 只在框内搜索（不是标记示例）"
                      onClick={onStartRoi}
                      className={cn(
                        'flex h-6 items-center gap-1 rounded-sm border px-2 text-badge transition-colors',
                        roiModeActive
                          ? 'border-brand bg-active text-brand'
                          : 'border-line bg-canvas text-dim hover:border-brand/50 hover:bg-raised hover:text-fg',
                      )}
                    >
                      <Crop className="size-3 shrink-0" strokeWidth={1.75} />
                      {roiModeActive ? '在画面上拖框…' : roi ? '重画 ROI' : '标记 ROI'}
                    </button>
                    {roi ? (
                      <button
                        type="button"
                        data-testid="yolo-roi-clear"
                        title="删掉搜索区域，恢复全屏"
                        onClick={() => setRoi(null)}
                        className="flex h-6 items-center gap-1 rounded-sm border border-line bg-canvas px-2 text-badge text-faint hover:border-err/50 hover:bg-raised hover:text-err"
                      >
                        <X className="size-3 shrink-0" strokeWidth={1.75} />
                        清除
                      </button>
                    ) : null}
                  </div>

                  {roi ? null : <p className="text-badge text-dim">全屏</p>}
                </>
              )}
            </div>
          </details>
        </div>
        {!annotationMode && runtimeCheck ? (
          <div className="border-t border-line pt-2">{runtimeCheck}</div>
        ) : null}
      </PanelDisclosure>

      <PanelDisclosure title="模型与环境" open={!ready || installing || undefined}>
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="yolo-model-manage"
              disabled={modelBusy || running}
              onClick={() => onOpenSelector()}
              className="h-6 rounded-sm px-2 text-badge text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
            >
              管理模型
            </button>
          </div>
          {modelInfo ? (
            <>
              <div className="flex items-center gap-2">
                <span className="shrink-0 text-badge text-faint">模型</span>
                <Select
                  data-testid="yolo-model-select"
                  aria-label="模型"
                  value={modelInfo.model}
                  disabled={modelBusy || running}
                  onChange={(event) => void switchModel(event.target.value)}
                  title="切换会重启推理进程，下次检测时加载"
                  className="flex-1"
                >
                  {modelInfo.models.length === 0 ? (
                    <option value={modelInfo.model}>{modelInfo.model}（缺失）</option>
                  ) : null}
                  {modelInfo.models.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </Select>
                <button
                  type="button"
                  data-testid="yolo-add-model"
                  disabled={modelBusy || running}
                  onClick={() => void addModel()}
                  title="从本机导入 .pt 权重（或内含 .pt 的 .zip），复制进组件模型目录"
                  className="flex h-6 shrink-0 items-center gap-1.5 rounded-sm border border-line px-2 text-badge text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
                >
                  <FolderPlus className="size-3.5" strokeWidth={1.75} />
                  导入模型…
                </button>
              </div>
              {modelUnregistered ? (
                <p data-testid="yolo-model-unregistered-panel" className="text-badge text-pending">
                  模型未登记
                </p>
              ) : null}
              <div className="flex min-h-[16px] items-center gap-2 text-badge">
                <span className="shrink-0 text-faint">推理设备</span>
                {deviceChip ? (
                  <span
                    data-testid="yolo-model-device"
                    className={cn('inline-flex items-center gap-1', deviceChip.tone)}
                    title={deviceChip.title}
                  >
                    <span className={cn('size-1.5 rounded-full', deviceChip.dot)} />
                    {deviceChip.text}
                    {deviceChip.text === 'CPU' ? '（较慢）' : ''}
                  </span>
                ) : (
                  <span className="text-faint">未启动</span>
                )}
                {modelBusy ? <span className="text-pending">切换中…</span> : null}
                {modelNote ? (
                  <span
                    className={cn(
                      'min-w-0 truncate',
                      modelNote.startsWith('已切换') || modelNote.startsWith('已导入')
                        ? 'text-confirmed'
                        : 'text-failed',
                    )}
                    title={modelNote}
                  >
                    {modelNote}
                  </span>
                ) : null}
              </div>
            </>
          ) : ready ? (
            <p className="text-badge text-faint">
              {modelUnavailable ? '当前引擎不支持读取模型列表' : '正在读取模型列表…'}
            </p>
          ) : null}

          {ready ? (
            <div className="flex items-center justify-between gap-2 text-badge text-faint">
              <span className="truncate">
                {status?.installed
                  ? `AI 组件${status.version ? ` v${status.version}` : ''} 已就绪`
                  : '开发态：引擎自带 AI 运行时'}
              </span>
              <button
                type="button"
                data-testid="yolo-install-component"
                disabled={running}
                onClick={() => void installFromFile()}
                title="安装/更换 AI 组件包（选择 .zip）"
                className="flex h-6 shrink-0 items-center gap-1.5 rounded-sm border border-line px-2 text-badge text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
              >
                <Download className="size-3.5" strokeWidth={1.75} />
                更换组件…
              </button>
            </div>
          ) : null}

          {checkingComponent ? <p className="text-badge text-faint">正在检查 AI 组件…</p> : null}

          {/* 组件未就绪才展开安装卡：就绪时界面上看不到"加载/检查"过程 */}
          {installing || (!loading && !ready) ? (
            <div
              className="flex flex-col gap-1.5 rounded-sm border border-pending/30 bg-pending/5 px-2 py-1.5 text-badge"
              data-testid="yolo-component-status"
            >
              <span className="text-pending">
                还没有安装 AI 组件（CPU 版约 400MB；有 NVIDIA 显卡建议装 CUDA 版，约 4~5GB，装一次即可）
              </span>
              {installing ? (
                <div className="flex flex-col gap-1">
                  <div className="h-1 w-full overflow-hidden rounded-full bg-raised">
                    <div
                      className="h-full bg-brand transition-[width]"
                      style={{ width: `${Math.max(3, progress)}%` }}
                    />
                  </div>
                  <span className="text-faint">{stage || '安装中…'}</span>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="yolo-install"
                    onClick={() => void install()}
                    className="flex h-6 w-fit items-center gap-1.5 rounded-sm border border-brand/50 px-2 text-brand hover:bg-brand/10"
                  >
                    <Download className="size-3.5" strokeWidth={1.75} /> 安装 AI 组件
                  </button>
                  <button
                    type="button"
                    data-testid="yolo-install-file"
                    onClick={() => void installFromFile()}
                    title="离线安装：选择已经下载好的组件 zip"
                    className="h-6 rounded-sm border border-line px-2 text-dim hover:bg-raised hover:text-fg"
                  >
                    从本地 zip 安装…
                  </button>
                </div>
              )}
              {error ? (
                <div className="text-failed">
                  {messageOf(error)}
                  <button
                    type="button"
                    onClick={() => void refresh()}
                    className="ml-1 underline hover:text-fg"
                  >
                    重试
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </PanelDisclosure>
    </>
  );
}
