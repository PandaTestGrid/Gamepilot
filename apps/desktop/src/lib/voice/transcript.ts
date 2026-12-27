/** 语音识别结果清洗：过滤 Whisper 在静音/噪声上常见的字幕鸣谢类幻觉。 */

const TRADITIONAL_TO_SIMPLIFIED: Readonly<Record<string, string>> = {
  製: '制',
  譯: '译',
  點: '点',
  贊: '赞',
  讚: '赞',
  訂: '订',
  閱: '阅',
  轉: '转',
  發: '发',
  觀: '观',
  謝: '谢',
  歡: '欢',
  請: '请',
  與: '与',
  為: '为',
  欄: '栏',
  賞: '赏',
  視: '视',
  聽: '听',
  鏡: '镜',
  貝: '贝',
  爾: '尔',
  組: '组',
  時: '时',
  間: '间',
  軸: '轴',
  壓: '压',
  對: '对',
  頻: '频',
  區: '区',
  關: '关',
  這: '这',
  個: '个',
  們: '们',
};

function normalizeForMatch(text: string): string {
  let out = '';
  for (const char of text) {
    out += TRADITIONAL_TO_SIMPLIFIED[char] ?? char;
  }
  return out.trim().replace(/\s+/g, ' ');
}

const HALLUCINATION_PATTERNS: readonly RegExp[] = [
  // 字幕鸣谢：字幕:xxx / 字幕制作:xxx / 字幕由 xxx 提供 / 本字幕由 xxx 制作
  /^[\s（(【[《]*(?:本|此)?字幕组?\s*(?:由\s*.+(?:提供|制作|翻译|校对|压制)|by\s*.+|(?:提供|制作|翻译|校对|时间轴|压制)(?:\s*[:：].*)?|[:：]\s*.+?)[\s）)】\]》]*$/iu,
  /明镜.*点点/u,
  /不吝点赞.*(?:订阅|转发)/u,
  /^(?:欢迎|请)?(?:订阅|关注|点赞|转发)(?:[、,，\s]*(?:订阅|关注|点赞|转发|打赏|支持|分享))*[!！。.]*$/u,
  /^(thanks? (you )?for watching|thank you for watching|subtitles? (?:by|provided)|captions? (?:by|provided)|amara\.org|please subscribe|don't forget to (?:like|subscribe))/iu,
  /^ご視聴ありがとうございました[。.!！]?$/u,
  /^(谢谢|感谢|多谢)(观看|收看|观赏|收听)[。.!！]?$/u,
];

function hasContent(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

export function isHallucination(text: string): boolean {
  const normalized = normalizeForMatch(text);
  if (!normalized) {
    return false;
  }
  if (!hasContent(normalized)) {
    return true;
  }
  if (HALLUCINATION_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return true;
  }
  return looksRepetitive(normalized);
}

function looksRepetitive(text: string): boolean {
  const clean = text.replace(/[\s\p{P}\p{S}]/gu, '');
  if (clean.length < 24) {
    return false;
  }
  const counts = new Map<string, number>();
  let max = 0;
  for (let index = 0; index <= clean.length - 4; index += 1) {
    const gram = clean.slice(index, index + 4);
    const next = (counts.get(gram) ?? 0) + 1;
    counts.set(gram, next);
    if (next > max) {
      max = next;
    }
  }
  return max >= 4 && max / (clean.length - 3) >= 0.12;
}

export function cleanTranscript(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return '';
  }
  const kept = trimmed
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && hasContent(line) && !isHallucination(line));
  return kept.join('\n').trim();
}

