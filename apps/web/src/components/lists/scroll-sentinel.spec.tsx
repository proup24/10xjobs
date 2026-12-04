import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScrollSentinel } from './scroll-sentinel';

type Observer = {
  cb: (e: { isIntersecting: boolean }[]) => void;
  opts: IntersectionObserverInit;
  disconnected: boolean;
};
let observers: Observer[] = [];

beforeEach(() => {
  observers = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      o: Observer;
      constructor(cb: Observer['cb'], opts: IntersectionObserverInit) {
        this.o = { cb, opts, disconnected: false };
        observers.push(this.o);
      }
      observe = vi.fn();
      disconnect() {
        this.o.disconnected = true;
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

const live = () => observers.filter((o) => !o.disconnected);

describe('ScrollSentinel', () => {
  it('calls onVisible when it comes into view', () => {
    const onVisible = vi.fn();
    render(<ScrollSentinel onVisible={onVisible} disabled={false} />);
    expect(observers[0].opts.rootMargin).toBe('400px');
    observers[0].cb([{ isIntersecting: false }]);
    expect(onVisible).not.toHaveBeenCalled();
    observers[0].cb([{ isIntersecting: true }]);
    expect(onVisible).toHaveBeenCalledTimes(1);
  });

  it('calls again after a load ends while still in view', () => {
    const onVisible = vi.fn();
    const { rerender, container } = render(
      <ScrollSentinel onVisible={onVisible} disabled={false} loading />,
    );
    expect(live()).toHaveLength(0);
    expect(container.querySelector('[data-slot=skeleton]')).not.toBeNull();
    rerender(<ScrollSentinel onVisible={onVisible} disabled={false} />);
    expect(container.querySelector('[data-slot=skeleton]')).toBeNull();
    expect(live()).toHaveLength(1);
    live()[0].cb([{ isIntersecting: true }]);
    expect(onVisible).toHaveBeenCalledTimes(1);
  });

  it('calls again after a background refetch ends while still in view', () => {
    const onVisible = vi.fn();
    const { rerender, container } = render(
      <ScrollSentinel onVisible={onVisible} disabled={false} busy />,
    );
    expect(live()).toHaveLength(0);
    expect(container.querySelector('[data-slot=skeleton]')).toBeNull();
    rerender(<ScrollSentinel onVisible={onVisible} disabled={false} />);
    expect(live()).toHaveLength(1);
    live()[0].cb([{ isIntersecting: true }]);
    expect(onVisible).toHaveBeenCalledTimes(1);
  });

  it('does nothing when disabled', () => {
    const onVisible = vi.fn();
    const { container } = render(
      <ScrollSentinel onVisible={onVisible} disabled />,
    );
    expect(observers).toHaveLength(0);
    expect(container.firstChild).toBeNull();
  });

  it('uses the given root for the observer', () => {
    const column = document.createElement('div');
    const { unmount } = render(
      <ScrollSentinel onVisible={vi.fn()} disabled={false} root={column} />,
    );
    expect(observers[0].opts.root).toBe(column);
    expect(observers[0].opts.rootMargin).toBe('400px');
    unmount();
    render(
      <ScrollSentinel
        onVisible={vi.fn()}
        disabled={false}
        root={{ current: column }}
      />,
    );
    expect(observers[1].opts.root).toBe(column);
  });

  it('uses the viewport without a root', () => {
    render(<ScrollSentinel onVisible={vi.fn()} disabled={false} />);
    expect(observers[0].opts.root).toBeNull();
  });
});
