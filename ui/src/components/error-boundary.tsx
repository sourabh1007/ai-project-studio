import { Component, type ErrorInfo, type ReactNode } from 'react';
import { classifyError } from '../lib/error-model.js';
import { recordFailure } from '../lib/failure-log.js';
import { describeThrown, reportClientError } from '../lib/client-log.js';

interface ErrorBoundaryProps {
  children: ReactNode;
  /** Optional custom fallback; receives the caught error and a reset callback. */
  fallback?: (error: Error, reset: () => void) => ReactNode;
  /** Human label used in the default fallback (e.g. "PR Review"). */
  label?: string;
  reloadPage?: () => void;
  /** Called once per caught error, after it has been logged. */
  onError?: (error: Error) => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Catches render/lifecycle errors in its subtree and shows a fallback instead of
 * letting the error unmount the whole React tree (which would blank the app).
 * A single misbehaving panel can fail in isolation while the rest of the IDE —
 * including the explorer/tree in the left panel — keeps working.
 */
export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Surface the error for debugging; it is otherwise swallowed by the boundary.
    console.error('[ErrorBoundary] caught render error', error, info);
    // Remember it locally so it appears in the Diagnostics & recovery surface.
    recordFailure(this.props.label ? `Render: ${this.props.label}` : 'Render', error);
    const thrown = describeThrown(error);
    reportClientError({
      level: 'error', source: 'render', message: thrown.message,
      detail: `${this.props.label ?? 'App'}${info.componentStack ? `\n${info.componentStack.trim().slice(0, 1_500)}` : ''}`,
      ...(thrown.stack ? { stack: thrown.stack } : {}),
    });
    this.props.onError?.(error);
  }

  reset = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    const { error } = this.state;
    if (error) {
      if (this.props.fallback) {
        return this.props.fallback(error, this.reset);
      }
      const model = classifyError(error);
      const needsReload = model.category === 'asset-load';
      return (
        <div className="error-boundary" role="alert">
          <h3>
            {model.title}
            {this.props.label ? ` in ${this.props.label}` : ''}
          </h3>
          <p className="error-boundary-message">{needsReload ? model.message : error.message}</p>
          <button
            type="button"
            className="error-boundary-retry"
            onClick={needsReload ? this.props.reloadPage ?? (() => window.location.reload()) : this.reset}
          >
            {needsReload ? 'Reload app' : 'Try again'}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
