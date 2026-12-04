import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import BoardLoading from '@/app/(app)/(board)/loading';
import IndeedLoading from '@/app/(app)/indeed/loading';
import PostsLoading from '@/app/(app)/posts/loading';
import ApplicationsLoading from '@/app/(app)/applications/loading';

afterEach(cleanup);

const placeholders = (name: string) =>
  screen.queryAllByTestId(name).map((el) => el.getAttribute('data-testid'));

describe('list page loading: the first frame of its page', () => {
  it('job board: heading, the filter row (list tabs, source select, window tabs), rows', () => {
    render(<BoardLoading />);
    expect(screen.getByRole('heading', { name: 'Matches' })).toBeTruthy();
    expect(placeholders('switch')).toEqual([]);
    expect(placeholders('list-tabs')).toHaveLength(1);
    expect(placeholders('source-select')).toHaveLength(1);
    expect(placeholders('window-tabs')).toHaveLength(1);
    expect(screen.getByLabelText('Loading')).toBeTruthy();
  });

  it('Indeed: the source switch under the heading, then the same filters', () => {
    render(<IndeedLoading />);
    const heading = screen.getByRole('heading', { name: 'Matches' });
    const sw = screen.getByTestId('switch');
    expect(
      heading.compareDocumentPosition(sw) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(heading.parentElement?.contains(sw)).toBe(false);
    expect(placeholders('source-select')).toHaveLength(1);
  });

  it('Social posts: the source switch beside the heading, and no source select', () => {
    render(<PostsLoading />);
    const heading = screen.getByRole('heading', { name: 'Social posts' });
    expect(heading.parentElement?.contains(screen.getByTestId('switch'))).toBe(
      true,
    );
    expect(placeholders('source-select')).toEqual([]);
    expect(placeholders('list-tabs')).toHaveLength(1);
    expect(placeholders('window-tabs')).toHaveLength(1);
  });

  it('shows no job detail skeleton: whether a job is open is not known yet', () => {
    render(<BoardLoading />);
    // One busy region: the list rows.
    expect(screen.getAllByLabelText('Loading')).toHaveLength(1);
  });

  it('Applications: the heading, the status tabs and rows, no window tabs', () => {
    render(<ApplicationsLoading />);
    expect(screen.getByRole('heading', { name: 'Applications' })).toBeTruthy();
    expect(placeholders('list-tabs')).toHaveLength(1);
    expect(placeholders('window-tabs')).toEqual([]);
    expect(placeholders('source-select')).toEqual([]);
    expect(placeholders('switch')).toEqual([]);
    expect(screen.getAllByLabelText('Loading')).toHaveLength(1);
  });
});
