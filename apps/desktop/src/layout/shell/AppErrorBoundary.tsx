/** Last-resort render containment and React component-stack diagnostics. */
import { Component, type ErrorInfo, type ReactNode } from 'react';

import { devLog } from '@/lib/rpc';

const reportedErrors = new WeakSet<object>();

// Shared with createRoot callbacks; retaining one reporter avoids divergent diagnostics.
// eslint-disable-next-line react-refresh/only-export-components
export function reportReactError(error: unknown, info: { componentStack?: string | null }): void {
  if (typeof error === 'object' && error !== null) {
    if (reportedErrors.has(error)) return;
    reportedErrors.add(error);
  }
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const componentStack = info.componentStack?.trim() || '(component stack unavailable)';
  console.error('[react] UI failure', error, componentStack);
  // Logging must not throw back into React's already failing commit path.
  try {
    devLog(
      `[react] ${message}\n${error instanceof Error ? (error.stack ?? '') : ''}\nComponent stack:\n${componentStack}`,
    );
  } catch {
    // The console report remains available if application logging also failed.
  }
}

function reloadPage(): void {
  window.location.reload();
}

export class AppErrorBoundary extends Component<
  { readonly children: ReactNode; readonly onReload?: () => void },
  { readonly error: Error | null }
> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    reportReactError(error, info);
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <main className="flex h-dvh min-h-0 items-center justify-center overflow-auto bg-canvas p-4 text-fg">
        <section
          role="alert"
          aria-labelledby="app-error-title"
          className="flex w-full max-w-xl flex-col items-start gap-3"
        >
          <h1 id="app-error-title" className="text-title font-medium">
            界面发生错误
          </h1>
          <p className="max-h-64 w-full overflow-auto whitespace-pre-wrap break-words text-body text-dim">
            {this.state.error.message}
          </p>
          <button
            type="button"
            onClick={this.props.onReload ?? reloadPage}
            className="min-h-8 rounded-sm border border-line bg-panel px-3 text-body text-fg transition-colors hover:bg-raised focus-visible:outline-1 focus-visible:outline-brand focus-visible:outline-offset-2"
          >
            重新加载
          </button>
        </section>
      </main>
    );
  }
}
