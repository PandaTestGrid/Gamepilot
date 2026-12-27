/** 朗读 AI 回复：使用系统 speechSynthesis（不可用时静默跳过）。 */

const MAX_SPEAK_CHARS = 2000;

function speechAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

function bcp47(language: string): string {
  const code = language.trim().toLowerCase();
  if (!code) return 'zh-CN';
  if (code === 'zh' || code.startsWith('zh-')) return code.startsWith('zh-') ? code : 'zh-CN';
  if (code === 'en' || code.startsWith('en-')) return code.startsWith('en-') ? code : 'en-US';
  return code;
}

export function speakableText(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[#>*_~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SPEAK_CHARS);
}

export function stopSpeaking(): void {
  if (!speechAvailable()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // 某些 WebView 的 speechSynthesis 会抛错，忽略
  }
}

export function isSpeaking(): boolean {
  if (!speechAvailable()) return false;
  try {
    return Boolean(window.speechSynthesis.speaking || window.speechSynthesis.pending);
  } catch {
    return false;
  }
}

export function speakReply(text: string, language = ''): boolean {
  if (!speechAvailable()) return false;
  const spoken = speakableText(text);
  if (!spoken) return false;
  try {
    const utterance = new SpeechSynthesisUtterance(spoken);
    utterance.lang = bcp47(language);
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    return false;
  }
}
