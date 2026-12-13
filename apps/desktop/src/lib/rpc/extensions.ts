import { rpc } from './transport';
export type ExtensionLocation = 'left' | 'right' | 'center' | 'bottom' | 'window';
export interface ExtensionPanel { id: string; title: string; entry?: string; view?: 'douzero.assistant.v1' | 'pikafish.assistant.v1' | 'gomoku.assistant.v1' | 'go.assistant.v1' | 'perfdeck.perf.v1'; location: ExtensionLocation }
export interface ExtensionInfo {
  id: string; name: string; version: string; enabled: boolean; installed: boolean;
  panels: ExtensionPanel[]; commands: { id: string; title: string; panel: string }[]; permissions: string[];
}
export interface ExtensionPanelPayload { html: string; renderer?: 'host' | 'webview'; panel: ExtensionPanel; extension: { id: string; name: string; version: string }; permissions: string[] }
export const listExtensions = (): Promise<{ extensions: ExtensionInfo[]; root: string }> => rpc('extension.list');
export const installExtension = (source: string): Promise<{ accepted: boolean }> => rpc('extension.install', { source });
export const removeExtension = (id: string): Promise<{ removed: boolean }> => rpc('extension.remove', { id });
export const enableExtension = (id: string, enabled: boolean): Promise<unknown> => rpc('extension.enable', { id, enabled });
export const loadExtensionPanel = (id: string, panel: string): Promise<ExtensionPanelPayload> => rpc('extension.panel', { id, panel });
export const callExtension = (id: string, method: string, params: Record<string, unknown>): Promise<unknown> => rpc('extension.call', { id, method, params });
