import { Component, type ErrorInfo, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { i18n } from '@/lib/i18n';

interface ErrorBoundaryProps {
  /** Panel content that may fail to render. */
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

/** Isolates render failures to a panel with a localized fallback and retry. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Panel render failed', error, info.componentStack);
  }

  private retry = (): void => {
    this.setState({ hasError: false });
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div
        role="alert"
        className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <p className="text-sm text-danger">{i18n.t('errorBoundary.title')}</p>
        <Button type="button" variant="outline" size="sm" onClick={this.retry}>
          {i18n.t('errorBoundary.retry')}
        </Button>
      </div>
    );
  }
}
