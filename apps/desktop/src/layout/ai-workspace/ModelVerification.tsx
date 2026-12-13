/**
 * 模型验证：把训练好的模型在数据集图片上跑一遍，预测框和标注框叠在同一张图上。
 *
 * 只跑「当前运行模型」（引擎预览接口用的就是它）：选中的模型不是当前模型时，
 * 先切换再验证，避免「以为在验证新模型、其实是旧模型」。
 */
import { Loader2, Play } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import type { DatasetBox, DatasetSample } from '@/lib/rpc';
import { messageOf } from '@/lib/errors';
import { previewYolo, yoloSetModel } from '@/lib/rpc';

import { buildRow, summarize, type VerifyRow } from './model-verification';

const MAX_IMAGES = 8;
const CONF_CHOICES = [0.25, 0.4, 0.55] as const;

/** 兼容旧引擎：没有 boxList 时退回单个 rect。 */
function groundTruthOf(sample: DatasetSample): readonly DatasetBox[] {
  if (sample.boxList && sample.boxList.length > 0) {
    return sample.boxList;
  }
  return sample.rect ? [{ label: sample.label, rect: sample.rect }] : [];
}

function boxStyle(rect: readonly [number, number, number, number]): React.CSSProperties {
  const [x, y, w, h] = rect;
  return {
    left: `${Math.max(0, Math.min(1, x)) * 100}%`,
    top: `${Math.max(0, Math.min(1, y)) * 100}%`,
    width: `${Math.max(0.02, Math.min(1 - x, w)) * 100}%`,
    height: `${Math.max(0.02, Math.min(1 - y, h)) * 100}%`,
  };
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export function ModelVerification({
  deviceId,
  modelName,
  currentModel,
  classes,
  samples,
  imgsz,
  onSwitched,
}: {
  readonly deviceId: string;
  /** 要验证的模型（下拉里选的那个） */
  readonly modelName: string;
  /** 引擎当前运行模型：不一致时验证前先切换 */
  readonly currentModel: string;
  readonly classes: readonly string[];
  readonly samples: readonly DatasetSample[];
  readonly imgsz: number;
  readonly onSwitched?: () => void;
}): ReactNode {
  const [rows, setRows] = useState<readonly VerifyRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [conf, setConf] = useState<number>(CONF_CHOICES[0]);

  const candidates = samples.filter((sample) => groundTruthOf(sample).length > 0).slice(0, MAX_IMAGES);
  const summary = summarize(rows);
  const isCurrent = currentModel.trim() === modelName.trim();

  const run = async (): Promise<void> => {
    if (busy || !deviceId || !modelName || candidates.length === 0) return;
    setBusy(true);
    setError('');
    setNote('');
    try {
      if (!isCurrent) {
        await yoloSetModel(modelName);
        setNote(`已切换到 ${modelName}，worker 重启约 3~10 秒`);
        onSwitched?.();
      }
      const next: VerifyRow[] = [];
      for (const [index, sample] of candidates.entries()) {
        const dets = await previewYolo(deviceId, {
          previewId: `verify-${Date.now()}-${index}`,
          classes: classes.length > 0 ? classes : undefined,
          examples: [],
          targetImage: sample.image,
          conf,
          iou: 0.45,
          imgsz,
          tile: false,
          tileSize: 640,
          freeze: false,
        }).then((result) => result.dets);
        next.push(
          buildRow(
            {
              id: `${sample.label}-${index}`,
              image: sample.image,
              width: sample.width,
              height: sample.height,
              groundTruth: groundTruthOf(sample),
            },
            dets,
          ),
        );
        setRows([...next]);
      }
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  if (candidates.length === 0) {
    return (
      <p data-testid="ws-verify-empty" className="text-badge text-faint">
        数据集里还没有带标注的图片，先标注几张再看效果。
      </p>
    );
  }

  return (
    <section data-testid="ws-verify" aria-label="模型验证" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-badge">
        <button
          type="button"
          data-testid="ws-verify-run"
          disabled={busy || !deviceId}
          onClick={() => void run()}
          className="flex h-7 items-center gap-1.5 rounded-sm border border-brand/50 px-3 text-brand enabled:hover:bg-brand/10 disabled:opacity-40"
        >
          {busy ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Play className="size-3.5" strokeWidth={1.75} />
          )}
          {busy ? '验证中…' : '跑验证'}
        </button>
        <label className="flex items-center gap-1 text-faint">
          置信度
          <select
            data-testid="ws-verify-conf"
            aria-label="验证置信度"
            value={conf}
            disabled={busy}
            onChange={(event) => setConf(Number(event.target.value))}
            className="h-7 rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none"
          >
            {CONF_CHOICES.map((value) => (
              <option key={value} value={value}>
                {value.toFixed(2)}
              </option>
            ))}
          </select>
        </label>
        <span className="text-faint">
          用 {candidates.length} 张带标注的图
          {isCurrent ? '' : ` · 会先切换到 ${modelName}`}
        </span>
        {!deviceId ? <span className="text-pending">先连接一台设备</span> : null}
      </div>

      {note ? (
        <p role="status" className="text-badge text-confirmed">
          {note}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="break-words text-badge text-failed">
          {error}
        </p>
      ) : null}

      {rows.length > 0 ? (
        <>
          <div data-testid="ws-verify-summary" className="grid grid-cols-2 gap-2 text-badge sm:grid-cols-4">
            {[
              ['召回', `${percent(summary.recall)}（${summary.matched}/${summary.groundTruth}）`],
              ['准确', `${percent(summary.precision)}（${summary.matched}/${summary.predictions}）`],
              ['平均置信度', percent(summary.meanConfidence)],
              ['图片', `${summary.images}`],
            ].map(([label, value]) => (
              <div
                key={label}
                className="flex flex-col gap-0.5 rounded-sm border border-line bg-panel px-2 py-1.5"
              >
                <span className="text-[10px] text-faint">{label}</span>
                <span className="text-body text-fg">{value}</span>
              </div>
            ))}
          </div>
          <p className="text-[10px] text-faint">
            <span className="mr-2 text-confirmed">▢ 实线 = 标注</span>
            <span className="text-pending">▢ 虚线 = 预测</span>
          </p>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] items-start gap-2">
            {rows.map((row) => (
              <figure key={row.id} className="m-0 flex flex-col gap-1">
                <div className="relative overflow-hidden rounded-sm border border-line bg-canvas">
                  <img src={row.image} alt="验证图" className="block w-full" draggable={false} />
                  {row.groundTruth.map((box, index) => (
                    <span
                      key={`gt-${index}`}
                      className="pointer-events-none absolute border border-confirmed"
                      style={boxStyle(box.rect)}
                    />
                  ))}
                  {row.dets.map((det, index) => (
                    <span
                      key={`det-${index}`}
                      title={`${det.class} ${det.conf.toFixed(2)}`}
                      className="pointer-events-none absolute border border-dashed border-pending"
                      style={boxStyle([
                        det.bbox[0] / Math.max(1, row.width),
                        det.bbox[1] / Math.max(1, row.height),
                        (det.bbox[2] - det.bbox[0]) / Math.max(1, row.width),
                        (det.bbox[3] - det.bbox[1]) / Math.max(1, row.height),
                      ])}
                    />
                  ))}
                </div>
                <figcaption className="flex flex-wrap gap-x-2 text-[10px] text-faint">
                  <span className="text-confirmed">标注 {row.groundTruth.length}</span>
                  <span className="text-pending">预测 {row.dets.length}</span>
                  <span>命中 {row.hits.length}</span>
                  {row.missed.length > 0 ? <span className="text-failed">漏 {row.missed.length}</span> : null}
                  {row.falsePositives.length > 0 ? (
                    <span className="text-pending">误 {row.falsePositives.length}</span>
                  ) : null}
                </figcaption>
              </figure>
            ))}
          </div>
        </>
      ) : null}
    </section>
  );
}
