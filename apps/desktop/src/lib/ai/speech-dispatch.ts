/** Collapse ASR revisions into one input. A partial is never promoted to a final instruction. */
import { isIncompleteSpeech } from './action-language';
import type { LiveInputCaption } from '@/lib/voice/live-input-transcription';
import type { HttpAutomation } from './http-automation';

export class SpeechDispatch {
  private id = '';
  private previous = '';
  private length = 0;
  private attempts = 0;
  private readonly ignored = new Set<string>();
  constructor(private readonly runtime: HttpAutomation, private readonly submit: (text: string) => void) {}
  get speaking(): boolean { return !!this.id; }
  interrupt(): void {
    if (this.id) this.ignored.add(this.id);
    if (this.ignored.size > 32) this.ignored.delete(this.ignored.values().next().value ?? '');
    this.id = '';
    this.runtime.speechEnded();
  }
  update(caption: LiveInputCaption, allowEarly: boolean): void {
    if (this.ignored.has(caption.id)) return;
    const text = caption.text.trim();
    if (caption.id !== this.id) {
      if (this.id) this.interrupt();
      this.id = caption.id;
      this.previous = '';
      this.length = this.attempts = 0;
    }
    if (caption.final) {
      this.interrupt();
      if (text && !/^[嗯呃啊哦唔哎，。…\s]+$/.test(text)) this.submit(text);
      return;
    }
    this.runtime.speaking(text);
    if (!allowEarly || text === this.previous || isIncompleteSpeech(text)) return;
    this.previous = text;
    const size = [...text.replace(/[\p{P}\s]/gu, '')].length;
    if (this.attempts >= 5 || size < (this.attempts ? this.length + 4 : 5)) return;
    this.attempts++;
    this.length = size;
    void this.runtime.partial(text);
  }
}
