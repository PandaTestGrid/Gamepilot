/** 评估 Tab（Evaluation Hub）：模型指标卡 + 类别表 + 验证集画廊。 */
import { useState } from 'react';
import type { ReactNode } from 'react';

import { DatasetSamples } from '@/components/training/DatasetSamples';
import type { DatasetPreview } from '@/lib/rpc';

import { ModelVerification } from '../ModelVerification';
import type { WorkspaceModelRow } from '../use-workspace-data';

function fmt(value: number | undefined, digits = 3): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '—';
}

function fmtTime(value: string | number | undefined): string {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

export function EvalTab({
  detectRows,
  currentModel,
  preview,
  deviceId,
  imgsz,
  onSwitched,
}: {
  readonly detectRows: readonly WorkspaceModelRow[];
  readonly currentModel: string;
  readonly preview: DatasetPreview | null;
  /** 跑验证要一台设备：引擎的预览接口按设备会话取模型 */
  readonly deviceId: string;
  readonly imgsz: number;
  readonly onSwitched?: () => void;
}): ReactNode {
  const initial = detectRows.find((row) => row.name === currentModel)?.name ?? detectRows[0]?.name ?? '';
  const [selected, setSelected] = useState(initial);
  const row = detectRows.find((item) => item.name === selected) ?? null;
  const detail = row?.detail ?? null;
  // 引擎 details.metrics 目前只承诺 mAP；precision/recall 有则展示（不新增契约）
  const metrics = (detail?.metrics ?? {}) as {
    readonly mAP50?: number;
    readonly mAP50_95?: number;
    readonly precision?: number;
    readonly recall?: number;
  };
  const classes = detail?.classes ?? [];
  const metric = (label: string, value: string): ReactNode => (
    <div key={label} className="flex flex-col gap-0.5 rounded-sm border border-line bg-panel px-2 py-1.5">
      <span className="text-[10px] text-faint">{label}</span>
      <span className="text-body text-fg">{value}</span>
    </div>
  );
  const samples = (preview?.samples ?? []).filter((sample) => {
    if (classes.length === 0) {
      return true;
    }
    const labels = sample.boxList?.map((box) => box.label) ?? [sample.label];
    return labels.some((label) => classes.includes(label));
  });

  return (
    <div data-testid="ws-eval" className="flex h-full flex-col gap-3 overflow-y-auto">
      <div className="flex flex-wrap items-center gap-2 text-badge">
        <span className="text-faint">模型</span>
        <select
          data-testid="ws-eval-model-select"
          aria-label="评估模型"
          value={selected}
          onChange={(event) => setSelected(event.target.value)}
          className="h-7 min-w-0 rounded-sm border border-line bg-canvas px-2 text-badge text-fg focus:border-brand focus:outline-none"
        >
          {detectRows.map((item) => (
            <option key={item.name} value={item.name}>
              {item.name}
              {item.name === currentModel ? '（当前）' : ''}
            </option>
          ))}
        </select>
        {detectRows.length === 0 ? (
          <span className="text-faint">还没有训练模型：先到「训练」Tab 训一个。</span>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {metric('mAP50', fmt(metrics.mAP50))}
        {metric('mAP50-95', fmt(metrics.mAP50_95))}
        {metric('Precision', fmt(metrics.precision))}
        {metric('Recall', fmt(metrics.recall))}
        {metric('模型大小', detail?.sizeMb !== undefined ? `${detail.sizeMb.toFixed(1)} MB` : '—')}
        {metric('创建时间', fmtTime(detail?.createdAt))}
      </div>

      <section className="flex flex-col gap-1 text-badge">
        <span className="font-medium text-fg">类别</span>
        {classes.length === 0 ? (
          <p className="text-faint">这个模型没有类别元数据。</p>
        ) : (
          <table data-testid="ws-eval-classes" className="w-full border-collapse text-badge">
            <thead>
              <tr className="border-b border-line text-left text-[10px] text-faint">
                <th className="px-1 py-1 font-normal">类别</th>
                <th className="px-1 py-1 text-right font-normal">图片</th>
                <th className="px-1 py-1 text-right font-normal">框</th>
              </tr>
            </thead>
            <tbody>
              {classes.map((label) => {
                const stat = preview?.classes.find((item) => item.label === label);
                return (
                  <tr key={label} className="border-b border-line/60">
                    <td className="px-1 py-1 text-fg">{label}</td>
                    <td className="px-1 py-1 text-right text-dim">{stat?.images ?? '—'}</td>
                    <td className="px-1 py-1 text-right text-dim">{stat?.boxes ?? '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className="flex flex-col gap-1">
        <span className="text-badge font-medium text-fg">验证效果</span>
        <ModelVerification
          deviceId={deviceId}
          modelName={row?.name ?? selected}
          currentModel={currentModel}
          classes={classes}
          samples={preview?.samples ?? []}
          imgsz={imgsz}
          onSwitched={onSwitched}
        />
      </section>

      <section className="flex flex-col gap-1">
        <span className="text-badge font-medium text-fg">验证集画廊</span>
        <DatasetSamples samples={samples} />
      </section>

      <p className="text-[10px] text-faint">当前指标来自训练时的验证集元数据；混淆矩阵/逐类评估后续版本。</p>
    </div>
  );
}
