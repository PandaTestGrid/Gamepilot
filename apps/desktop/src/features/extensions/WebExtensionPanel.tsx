import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ExtensionPanelPayload } from '@/lib/rpc/extensions';
import { createHostExtensionSdk } from './host-extension-sdk';

/**
 * Runs third-party HTML inside an opaque-origin iframe. The iframe only gets the
 * narrow postMessage SDK; it never receives Tauri, Node or parent-DOM access.
 */
const BOOTSTRAP = `<script>(function () {
  'use strict';
  var pending = new Map();
  var sequence = 0;
  var channel = 'gamepilot';
  function send(message) { parent.postMessage(message, '*'); }
  function call(method, params) {
    return new Promise(function (resolve, reject) {
      var id = 'r' + (++sequence);
      var timer = setTimeout(function () {
        pending.delete(id);
        reject(new Error('GamePilot call timed out'));
      }, 65000);
      pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      send({ channel: channel, type: 'call', id: id, method: method, params: params || {} });
    });
  }
  window.addEventListener('message', function (event) {
    if (event.source !== parent) return;
    var data = event.data;
    if (!data || data.channel !== 'gamepilot-host') return;
    if (data.type === 'context') {
      window.gamepilotContext = data.context || null;
      window.dispatchEvent(new CustomEvent('gamepilot:context', { detail: window.gamepilotContext }));
      return;
    }
    var item = pending.get(data.id);
    if (!item) return;
    clearTimeout(item.timer);
    pending.delete(data.id);
    if (data.ok) item.resolve(data.result);
    else item.reject(new Error(typeof data.error === 'string' ? data.error : 'GamePilot call failed'));
  });
  var sdk = {
    call: call,
    get context() { return window.gamepilotContext || null; },
    storage: {
      get: function () { return call('storage.get', {}).then(function (value) { return value && value.value; }); },
      set: function (value) { return call('storage.set', { value: value }).then(function (value) { return value && value.saved; }); }
    },
    vision: {
      models: function () { return call('vision.models', {}); },
      capture: function (params) { return call('vision.capture', params || {}); },
      detect: function (params) { return call('vision.detect', params || {}); },
      matchTemplates: function (params) { return call('vision.matchTemplates', params || {}); },
      detectClassify: function (params) { return call('vision.detectClassify', params || {}); },
      classify: function (params) { return call('vision.classify', params || {}); }
    },
    device: {
      tap: function (params) { return call('device.tap', params || {}); }
    },
    model: {
      infer: function (input, timeoutMs) { return call('model.infer', { input: input, timeout_ms: timeoutMs || 10000 }); }
    },
    perf: {
      capabilities: function () { return call('perf.capabilities', {}); },
      devices: function () { return call('perf.devices', {}); },
      apps: function (params) { return call('perf.apps', params || {}); },
      processes: function (params) { return call('perf.processes', params || {}); },
      metrics: function (params) { return call('perf.metrics', params || {}); },
      job: function (params) { return call('perf.job', params || {}); },
      poll: function (params) { return call('perf.poll', params || {}); },
      sessions: function () { return call('perf.sessions', {}); },
      start: function (params) { return call('perf.start', params || {}); },
      cancel: function (params) { return call('perf.cancel', params || {}); },
      stop: function (params) { return call('perf.stop', params || {}); },
      export: function (params) { return call('perf.export', params || {}); }
    }
  };
  Object.defineProperty(window, 'gamepilotContext', { value: null, writable: true, configurable: false });
  Object.defineProperty(window, 'gamepilot', { value: Object.freeze(sdk), writable: false, configurable: false });
  send({ channel: channel, type: 'ready' });
})();</script>`;
const CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";

function injectRuntime(html: string): string {
  const csp = `<meta http-equiv="Content-Security-Policy" content="${CSP}">`;
  const head = /<head(?:\s[^>]*)?>/i;
  if (head.test(html)) return html.replace(head, (tag) => `${tag}${csp}${BOOTSTRAP}`);
  const htmlTag = /<html(?:\s[^>]*)?>/i;
  if (htmlTag.test(html)) return html.replace(htmlTag, (tag) => `${tag}<head>${csp}${BOOTSTRAP}</head>`);
  return `<head>${csp}${BOOTSTRAP}</head>${html}`;
}

interface CallMessage {
  channel: 'gamepilot';
  type: 'call';
  id: string;
  method: string;
  params?: Record<string, unknown>;
}

function isCall(value: unknown): value is CallMessage {
  if (!value || typeof value !== 'object') return false;
  const data = value as Record<string, unknown>;
  return (
    data.channel === 'gamepilot' &&
    data.type === 'call' &&
    typeof data.id === 'string' &&
    data.id.length > 0 &&
    data.id.length <= 128 &&
    typeof data.method === 'string' &&
    data.method.length > 0 &&
    (data.params === undefined ||
      (data.params !== null && typeof data.params === 'object' && !Array.isArray(data.params)))
  );
}

export function WebExtensionPanel({
  extensionId,
  payload,
}: {
  extensionId: string;
  payload: ExtensionPanelPayload;
}): ReactNode {
  const frame = useRef<HTMLIFrameElement>(null);
  const bridge = useRef<ReturnType<typeof createHostExtensionSdk> | null>(null);
  const [error, setError] = useState('');
  const html = payload.renderer === 'web' ? payload.html : '';

  useEffect(() => {
    const connection = createHostExtensionSdk(extensionId, payload.permissions);
    bridge.current = connection;
    const sendContext = (): void => {
      const target = frame.current?.contentWindow;
      if (!target) return;
      target.postMessage({ channel: 'gamepilot-host', type: 'context', context: connection.sdk.context }, '*');
    };
    const stopContext = connection.sdk.onContextChanged(sendContext);
    const onMessage = (event: MessageEvent): void => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const data = event.data as { channel?: unknown; type?: unknown } | null;
      if (!data || data.channel !== 'gamepilot') return;
      if (data.type === 'ready') {
        sendContext();
        return;
      }
      if (!isCall(data)) return;
      const respond = (ok: boolean, result?: unknown, message?: string): void => {
        const target = frame.current?.contentWindow;
        if (!target) return;
        target.postMessage(ok
          ? { channel: 'gamepilot-host', type: 'result', id: data.id, ok: true, result }
          : { channel: 'gamepilot-host', type: 'result', id: data.id, ok: false, error: message ?? 'Extension call failed' }, '*');
      };
      try {
        void connection.sdk.invoke(data.method, data.params ?? {}).then(
          (result) => respond(true, result),
          (cause: unknown) => respond(false, undefined, cause instanceof Error ? cause.message : undefined),
        );
      } catch (cause) {
        respond(false, undefined, cause instanceof Error ? cause.message : undefined);
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      stopContext();
      connection.dispose();
      bridge.current = null;
    };
  }, [extensionId, payload.permissions]);

  useEffect(() => {
    if (payload.renderer !== 'web' || !html) setError('此扩展的 Web 面板缺少入口 HTML');
  }, [html, payload.renderer]);

  if (payload.renderer !== 'web' || !html) {
    return <div role="alert" className="p-2 text-badge text-failed">此扩展的 Web 面板不可用</div>;
  }
  return (
    <div className="relative h-full min-h-0 bg-canvas" data-extension-renderer="web" data-extension-version={payload.extension.version}>
      <iframe
        ref={frame}
        title={`${payload.extension.name} · ${payload.panel.title}`}
        sandbox="allow-scripts"
        srcDoc={injectRuntime(html)}
        className="h-full w-full border-0 bg-canvas"
        onLoad={() => {
          const target = frame.current?.contentWindow;
          const connection = bridge.current;
          if (!target || !connection) return;
          target.postMessage({ channel: 'gamepilot-host', type: 'context', context: connection.sdk.context }, '*');
        }}
      />
      {error ? <div role="alert" className="absolute inset-x-0 bottom-0 bg-failed/15 p-1 text-badge text-failed">{error}</div> : null}
    </div>
  );
}
