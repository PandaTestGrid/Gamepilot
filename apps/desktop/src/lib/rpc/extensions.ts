import { rpc } from './transport';

export interface ExtensionCommand { id: string; title: string }
export interface ExtensionView {
  id: string;
  title: string;
  kind?: 'declarative' | 'web';
  entry?: string;
}
/** Internal workbench location preference (not part of the extension manifest). */
export type ExtensionLocation = 'left' | 'right' | 'center' | 'bottom' | 'window';
export type ExtensionPanel = ExtensionView;

export interface ExtensionManifestInfo {
  manifestVersion: number;
  apiVersion: number;
  engines: { gamepilot: string };
  platforms: string[];
  publisher?: string;
  description?: string;
  homepage?: string;
}

export interface ExtensionRuntimeStatus {
  type: 'python' | 'executable';
  status: 'inactive' | 'starting' | 'active' | 'error';
  error?: string;
}

export interface ExtensionInfo extends ExtensionManifestInfo {
  id: string;
  name: string;
  version: string;
  previousVersion?: string;
  enabled: boolean;
  installed: boolean;
  path?: string;
  commands: ExtensionCommand[];
  views: ExtensionView[];
  runtime: ExtensionRuntimeStatus;
}

export interface ExtensionFormOption { label: string; value: string | number | boolean | null }
export interface ExtensionFormField {
  name: string;
  label: string;
  kind: 'text' | 'number' | 'select' | 'checkbox' | 'textarea';
  value?: string | number | boolean | null;
  options?: ExtensionFormOption[];
  placeholder?: string;
}
export interface ExtensionListItem {
  text: string;
  detail?: string;
  action?: string;
  values?: Record<string, unknown>;
}

export type ExtensionUiNode =
  | { type: 'stack' | 'row'; children: ExtensionUiNode[] }
  | { type: 'section'; title: string; children: ExtensionUiNode[] }
  | { type: 'text'; text: string; muted?: boolean }
  | { type: 'button'; label: string; action: string; variant?: 'primary' | 'secondary'; disabled?: boolean; values?: Record<string, unknown> }
  | { type: 'form'; action: string; submitLabel?: string; fields: ExtensionFormField[] }
  | { type: 'divider' }
  | { type: 'list'; items: ExtensionListItem[] }
  | { type: 'image'; src: string; alt?: string; maxHeight?: number };

interface ExtensionViewPayloadBase {
  extension: { id: string; name: string; version: string };
  view: ExtensionView;
}

export interface ExtensionDeclarativeViewPayload extends ExtensionViewPayloadBase {
  kind?: 'declarative';
  ui: ExtensionUiNode;
  state: unknown;
}

export interface ExtensionWebViewPayload extends ExtensionViewPayloadBase {
  kind: 'web';
  html: string;
  state: null;
}

export type ExtensionViewPayload = ExtensionDeclarativeViewPayload | ExtensionWebViewPayload;

export const listExtensions = (): Promise<{ extensions: ExtensionInfo[]; root: string }> => rpc('extension.list');
export const installExtension = (source: string): Promise<{ accepted: boolean }> =>
  rpc('extension.install', { source });

export interface ExtensionCreateCommand {
  readonly id: string;
  readonly title: string;
  readonly code: string;
}

export interface ExtensionCreateParams {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly version?: string;
  readonly commands?: readonly ExtensionCreateCommand[];
  readonly view?: { readonly title: string; readonly render: string; readonly action?: string };
}

export interface ExtensionCreateResult {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly commands: readonly ExtensionCommand[];
  readonly views: readonly ExtensionView[];
}

export const createExtension = (params: ExtensionCreateParams): Promise<ExtensionCreateResult> =>
  rpc('extension.create', { ...params });
export const removeExtension = (id: string): Promise<{ removed: boolean }> => rpc('extension.remove', { id });
export const enableExtension = (id: string, enabled: boolean): Promise<unknown> =>
  rpc('extension.enable', { id, enabled });
export const rollbackExtension = (
  id: string,
): Promise<{ id: string; version: string; previousVersion: string; installed: boolean; enabled: boolean }> =>
  rpc('extension.rollback', { id });

export const runExtensionCommand = (
  id: string,
  command: string,
  args?: Record<string, unknown>,
): Promise<{ result: unknown }> =>
  rpc('extension.command', { id, command, ...(args ? { args } : {}) });

export const loadExtensionView = (
  id: string,
  view: string,
  state?: unknown,
): Promise<ExtensionViewPayload> =>
  rpc('extension.view', { id, view, ...(state !== undefined ? { state } : {}) });

export const runExtensionAction = (
  id: string,
  view: string,
  action: string,
  values?: Record<string, unknown>,
  state?: unknown,
): Promise<ExtensionViewPayload> =>
  rpc('extension.action', {
    id,
    view,
    action,
    ...(values ? { values } : {}),
    ...(state !== undefined ? { state } : {}),
  });

export const invokeExtension = (
  id: string,
  method: string,
  params?: Record<string, unknown>,
): Promise<{ result: unknown }> =>
  rpc('extension.invoke', { id, method, ...(params ? { params } : {}) });

export interface RegistryExtension {
  id: string;
  name: string;
  version: string;
  platforms: string[];
  download?: string;
  sha256?: string;
  size?: number;
  description?: string;
  publisher?: string;
  homepage?: string;
  minGamepilot?: string;
  assets?: { platform: string; download: string; sha256: string; size: number }[];
}
export interface ExtensionRegistry { schemaVersion: 1; extensions: RegistryExtension[]; platform?: string }
export const getExtensionRegistry = (): Promise<ExtensionRegistry> => rpc('extension.registry');
export const installRegistryExtension = (id: string): Promise<{ accepted: boolean }> =>
  rpc('extension.registry.install', { id });
