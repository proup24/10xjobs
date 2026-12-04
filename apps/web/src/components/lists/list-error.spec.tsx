import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ListError } from './list-error';

describe('ListError', () => {
  it('Retry calls onRetry', () => {
    const onRetry = vi.fn();
    render(<ListError onRetry={onRetry} />);
    expect(screen.getByText("Couldn't load this list.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
