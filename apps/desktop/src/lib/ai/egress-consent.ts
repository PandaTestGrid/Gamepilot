/** AI 外发同意：第一次把画面（截图）或语音发给某个服务前确认，并记住该服务。 */

import { confirmAction } from '@/stores/confirm.store';
import { permissionAutoConfirms, type AgentToolPermission } from './agent-tool-permissions';

export type EgressKind = 'screen' | 'audio';

const STORAGE_KEY = 'gamepilot.ai-egress-consent.v1';

type ConsentMap = Record<string, Partial<Record<EgressKind, boolean>>>;

export function egressHost(baseUrl: string): string {
  const text = (baseUrl || '').trim();
  try {
    const host = new URL(text).host.toLowerCase();
    return host || text.toLowerCase();
  } catch {
    return text.toLowerCase() || '未知服务';
  }
}

function load(): ConsentMap {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as ConsentMap) : {};
  } catch {
    return {};
  }
}

function save(map: ConsentMap): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // 存不下就下次再问
  }
}

export function hasEgressConsent(baseUrl: string, kind: EgressKind): boolean {
  return load()[egressHost(baseUrl)]?.[kind] === true;
}

export function grantEgressConsent(baseUrl: string, kind: EgressKind): void {
  const map = load();
  const host = egressHost(baseUrl);
  map[host] = { ...map[host], [kind]: true };
  save(map);
}

/** 返回 true 表示允许发送；完全权限自动放行，拒绝或超时返回 false。 */
export async function ensureEgressConsent(
  baseUrl: string,
  kind: EgressKind,
  permission: AgentToolPermission,
  signal?: AbortSignal,
): Promise<boolean> {
  if (hasEgressConsent(baseUrl, kind)) {
    return true;
  }
  if (permissionAutoConfirms(permission)) {
    return true;
  }
  const host = egressHost(baseUrl);
  const noun = kind === 'screen' ? '画面/截图' : '语音';
  const allowed = await confirmAction(
    {
      title: `允许发送${noun}？`,
      message: `AI 会把${noun}发送给 ${host}。允许后会记住这个服务。`,
      confirmLabel: '允许',
      cancelLabel: '拒绝',
    },
    signal,
  );
  if (allowed) {
    grantEgressConsent(baseUrl, kind);
  }
  return allowed;
}

/** 会话消息里是否带有截图（image_url）——发请求前据此触发画面外发同意。 */
export function conversationHasImages(
  messages: readonly { readonly content?: unknown }[],
): boolean {
  return messages.some((message) => {
    if (!Array.isArray(message.content)) {
      return false;
    }
    return message.content.some((part) => {
      if (!part || typeof part !== 'object') {
        return false;
      }
      const type = (part as { type?: unknown }).type;
      return type === 'image_url' || type === 'image';
    });
  });
}
