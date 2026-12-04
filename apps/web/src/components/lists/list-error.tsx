'use client';

import { QueryErrorResetBoundary } from '@tanstack/react-query';
import { Component, Suspense, type ReactNode } from 'react';
import { Alert, AlertAction, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ListSkeleton } from './list-skeleton';

export function ListError({
  onRetry,
  title = "Couldn't load this list.",
}: {
  onRetry: () => void;
  title?: string;
}) {
  return (
    <Alert>
      <AlertTitle>{title}</AlertTitle>
      <AlertAction>
        <Button variant="outline" size="sm" onClick={onRetry}>
          Retry
        </Button>
      </AlertAction>
    </Alert>
  );
}

class Boundary extends Component<
  { onReset: () => void; title?: string; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <ListError
        title={this.props.title}
        onRetry={() => {
          this.props.onReset();
          this.setState({ failed: false });
        }}
      />
    );
  }
}

/**
 * Suspense (skeleton rows, or `fallback`) and an error boundary (inline Retry, titled `title`)
 * around a read. Key it by what it reads, so an error from one read doesn't stick to the next.
 */
export function ListBoundary({
  children,
  fallback = <ListSkeleton />,
  title,
}: {
  children: ReactNode;
  fallback?: ReactNode;
  title?: string;
}) {
  return (
    <QueryErrorResetBoundary>
      {({ reset }) => (
        <Boundary onReset={reset} title={title}>
          <Suspense fallback={fallback}>{children}</Suspense>
        </Boundary>
      )}
    </QueryErrorResetBoundary>
  );
}
