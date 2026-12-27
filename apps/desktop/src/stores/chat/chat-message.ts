import type { PluginCard } from '@/lib/ai/plugin-interaction';

export interface ChatToolView {
  readonly name: string;
  readonly label: string;
  readonly detail?: string;
  readonly image?: string;
  readonly status: 'running' | 'done' | 'error';
  readonly plugin?: PluginCard;
}

export interface ChatMessage {
  readonly id: number;
  readonly role: 'user' | 'assistant' | 'tool';
  readonly text: string;
  readonly images?: readonly string[];
  readonly reasoning: string;
  readonly streaming: boolean;
  readonly error: string | null;
  readonly finishReason?: string | null;
  readonly tool?: ChatToolView;
}

export interface ChatHistoryEntry {
  readonly id: number;
  readonly title: string;
  readonly messages: readonly ChatMessage[];
  readonly updatedAt: number;
}
