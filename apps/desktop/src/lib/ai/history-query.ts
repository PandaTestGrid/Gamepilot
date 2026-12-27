/** Parse the slow brain's read-only recall directives into a bounded timeline query. */
export interface HistoryRecallQuery {
  fromTs?: number;
  toTs?: number;
  fromSeq?: number;
  toSeq?: number;
  fromTurn?: number;
  toTurn?: number;
  keyword?: string;
  limit?: number;
  maxFrames?: number;
}

const MAX_KEYWORD_CHARS = 200;

function integer(value: unknown, label: string, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${label} 参数无效`);
  }
  return value;
}

function optionalNumber(value: unknown, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`${label} 参数无效`);
  return value;
}

function optionalKeyword(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.length > MAX_KEYWORD_CHARS) throw new Error('历史关键词无效');
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function normalize(query: HistoryRecallQuery): HistoryRecallQuery {
  if (typeof query !== 'object' || query === null || Array.isArray(query)) throw new Error('历史查询参数无效');
  const out: HistoryRecallQuery = {};
  const fromTs = optionalNumber(query.fromTs, 'fromTs');
  const toTs = optionalNumber(query.toTs, 'toTs');
  if (fromTs !== undefined) out.fromTs = fromTs;
  if (toTs !== undefined) out.toTs = toTs;
  if (fromTs !== undefined && toTs !== undefined && fromTs > toTs) throw new Error('历史时间范围倒置');
  for (const [lower, upper] of [['fromSeq', 'toSeq'], ['fromTurn', 'toTurn']] as const) {
    const a = query[lower] === undefined ? undefined : integer(query[lower], lower, 0, Number.MAX_SAFE_INTEGER);
    const b = query[upper] === undefined ? undefined : integer(query[upper], upper, 0, Number.MAX_SAFE_INTEGER);
    if (a !== undefined) out[lower] = a;
    if (b !== undefined) out[upper] = b;
    if (a !== undefined && b !== undefined && a > b) throw new Error('历史范围倒置');
  }
  const keyword = optionalKeyword(query.keyword);
  if (keyword !== undefined) out.keyword = keyword;
  if (query.limit !== undefined) out.limit = integer(query.limit, 'limit', 1, 200);
  if (query.maxFrames !== undefined) out.maxFrames = integer(query.maxFrames, 'maxFrames', 0, 64);
  return out;
}

export function parseHistoryRecallQuery(raw: string | HistoryRecallQuery, now: number = Date.now()): HistoryRecallQuery {
  if (typeof raw !== 'string') return normalize(raw);
  const text = raw.trim().replace(/^recall_history\s+/i, '');
  if (!text) throw new Error('历史查询不能为空');
  let match = /^last\s+(\d+(?:\.\d+)?)(s|m|h)(?:\s+"([^"\n]*)")?$/i.exec(text);
  if (match) {
    const amount = Number(match[1]);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 24 * 30) throw new Error('历史回看时间范围无效');
    const unit = ({ s: 1000, m: 60_000, h: 3_600_000 } as const)[match[2]!.toLowerCase() as 's' | 'm' | 'h'];
    const query: HistoryRecallQuery = { fromTs: Math.max(0, now - amount * unit) };
    const keyword = optionalKeyword(match[3]);
    if (keyword) query.keyword = keyword;
    return query;
  }
  match = /^(turns|seq)\s+(\d+)\s*-\s*(\d+)(?:\s+"([^"\n]*)")?$/i.exec(text);
  if (match) {
    const from = Number(match[2]);
    const to = Number(match[3]);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from > to) throw new Error('历史回看范围无效');
    const query: HistoryRecallQuery = match[1]!.toLowerCase() === 'seq' ? { fromSeq: from, toSeq: to } : { fromTurn: from, toTurn: to };
    const keyword = optionalKeyword(match[4]);
    if (keyword) query.keyword = keyword;
    return query;
  }
  throw new Error('不支持的历史查询；可写 last 5m、turns 1-3 或 seq 2-8');
}
