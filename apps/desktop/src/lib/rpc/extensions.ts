import { rpc } from './transport';
export type ExtensionLocation = 'left' | 'right' | 'center' | 'bottom' | 'window';
export type ExtensionRenderer = 'host' | 'web';
export interface ExtensionPanel { id: string; title: string; renderer?: ExtensionRenderer; entry?: string; view?: string; location: ExtensionLocation }
export interface ExtensionInfo {
  id: string; name: string; version: string; previousVersion?: string; enabled: boolean; installed: boolean;
  panels: ExtensionPanel[]; commands: { id: string; title: string; panel: string }[]; permissions: string[];
}
export interface ExtensionPanelPayload { html: string; renderer: ExtensionRenderer; panel: ExtensionPanel; extension: { id: string; name: string; version: string; apiVersion?: number }; permissions: string[] }
export const listExtensions = (): Promise<{ extensions: ExtensionInfo[]; root: string }> => rpc('extension.list');
export const installExtension = (source: string): Promise<{ accepted: boolean }> => rpc('extension.install', { source });
export const removeExtension = (id: string): Promise<{ removed: boolean }> => rpc('extension.remove', { id });
export const enableExtension = (id: string, enabled: boolean): Promise<unknown> => rpc('extension.enable', { id, enabled });
export const rollbackExtension = (id: string): Promise<{ id: string; version: string; previousVersion: string; installed: boolean; enabled: boolean }> => rpc('extension.rollback', { id });
export const loadExtensionPanel = (id: string, panel: string): Promise<ExtensionPanelPayload> => rpc('extension.panel', { id, panel });
export const callExtension = (id: string, method: string, params: Record<string, unknown>): Promise<unknown> => rpc('extension.call', { id, method, params });

export interface RegistryExtension {
  id: string; name: string; version: string; apiVersion: number;
  platforms: string[]; permissions: string[]; download: string; sha256: string; size: number;
  description?: string; publisher?: string; homepage?: string; minGamepilot?: string;
}
export interface ExtensionRegistry { schemaVersion: 1; extensions: RegistryExtension[] }
export const getExtensionRegistry = (): Promise<ExtensionRegistry> => rpc('extension.registry');
export const installRegistryExtension = (id: string): Promise<{ accepted: boolean }> => rpc('extension.registry.install', { id });
