/** Isolated custom UI container: plugin-provided self-contained HTML + host bridge. */
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { invokeExtension } from '@/lib/rpc/extensions';
import {
  observeExtensionDeviceContext,
  readExtensionDeviceContext,
  type ExtensionDeviceContext,
} from './active-device-context';

function injection(extensionId: string, version: string, context: ExtensionDeviceContext): string {
  const payload = JSON.stringify({ id: extensionId, version, context }).replace(/</g, '\\u003c');
  return `<script>(function(){
  var init = ${payload};
  var context = init.context;
  var pending = new Map();
  var seq = 0;
  var listeners = new Set();
  window.addEventListener('message', function(event){
    if (event.source !== window.parent) return;
    var message = event.data;
    if (!message || message.__gamepilot !== 'host') return;
    if (message.kind === 'context') {
      context = message.context;
      listeners.forEach(function(listener){ try { listener(context); } catch (_) {} });
      return;
    }
    if (message.kind === 'response') {
      var item = pending.get(message.id);
      if (!item) return;
      pending.delete(message.id);
      if (message.ok) item.resolve(message.value);
      else item.reject(new Error(typeof message.error === 'string' ? message.error : 'Extension call failed'));
    }
  });
  window.gamepilot = {
    extension: { id: init.id, version: init.version },
    get context(){ return context; },
    invoke: function(method, params){
      return new Promise(function(resolve, reject){
        var id = ++seq;
        pending.set(id, { resolve: resolve, reject: reject });
        window.parent.postMessage({ __gamepilot: 'plugin', kind: 'invoke', id: id, method: String(method), params: params || {} }, '*');
      });
    },
    onContextChanged: function(listener){
      listeners.add(listener);
      return function(){ listeners.delete(listener); };
    }
  };
})();</script>`;
}

export function ExtensionWebView({
  extensionId,
  title,
  version,
  html,
}: {
  extensionId: string;
  title: string;
  version: string;
  html: string;
}): ReactNode {
  const frame = useRef<HTMLIFrameElement>(null);
  const initialContext = useMemo(() => readExtensionDeviceContext(), []);
  const source = useMemo(() => {
    const script = injection(extensionId, version, initialContext);
    return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => head + script) : script + html;
  }, [extensionId, version, html, initialContext]);

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const windowRef = frame.current?.contentWindow;
      if (!windowRef || event.source !== windowRef) return;
      const message = event.data as Record<string, unknown> | null;
      if (!message || message.__gamepilot !== 'plugin' || message.kind !== 'invoke') return;
      const id = message.id;
      const method = message.method;
      if (typeof id !== 'number' || typeof method !== 'string') return;
      const params = typeof message.params === 'object' && message.params !== null ? message.params : {};
      void invokeExtension(extensionId, 'invoke', { method, params })
        .then((result) => {
          windowRef.postMessage(
            { __gamepilot: 'host', kind: 'response', id, ok: true, value: result.result },
            '*',
          );
        })
        .catch((cause: unknown) => {
          windowRef.postMessage(
            {
              __gamepilot: 'host',
              kind: 'response',
              id,
              ok: false,
              error: cause instanceof Error ? cause.message : String(cause),
            },
            '*',
          );
        });
    };
    window.addEventListener('message', onMessage);
    const stop = observeExtensionDeviceContext((context) => {
      frame.current?.contentWindow?.postMessage({ __gamepilot: 'host', kind: 'context', context }, '*');
    });
    return () => {
      window.removeEventListener('message', onMessage);
      stop();
    };
  }, [extensionId]);

  return (
    <iframe
      ref={frame}
      title={title}
      srcDoc={source}
      sandbox="allow-scripts"
      className="h-full min-h-0 w-full flex-1 border-0 bg-canvas"
    />
  );
}
