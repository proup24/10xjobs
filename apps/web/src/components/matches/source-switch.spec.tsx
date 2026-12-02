import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SourceSwitch } from './source-switch';

afterEach(cleanup);

const href = (name: string) =>
  screen.getByRole('link', { name }).getAttribute('href');
const current = (name: string) =>
  screen.getByRole('link', { name }).getAttribute('aria-current');

describe('SourceSwitch', () => {
  it('links Job board to /, Indeed to /indeed and Social posts to /posts', () => {
    render(
      <SourceSwitch current="job_board" tabs={{ indeed: true, posts: true }} />,
    );
    expect(href('Job board')).toBe('/');
    expect(href('Indeed')).toBe('/indeed');
    expect(href('Social posts')).toBe('/posts');
    expect(screen.getAllByRole('link').map((l) => l.textContent)).toEqual([
      'Job board',
      'Indeed',
      'Social posts',
    ]);
  });

  it('shows Indeed only when tabs.indeed', () => {
    render(
      <SourceSwitch
        current="job_board"
        tabs={{ indeed: false, posts: true }}
      />,
    );
    expect(screen.queryByRole('link', { name: 'Indeed' })).toBeNull();
    cleanup();
    render(
      <SourceSwitch
        current="job_board"
        tabs={{ indeed: true, posts: false }}
      />,
    );
    expect(screen.getByRole('link', { name: 'Indeed' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Social posts' })).toBeNull();
  });

  it('marks the current tab', () => {
    const tabs = { indeed: true, posts: true };
    for (const [value, name] of [
      ['job_board', 'Job board'],
      ['indeed', 'Indeed'],
      ['posts', 'Social posts'],
    ] as const) {
      render(<SourceSwitch current={value} tabs={tabs} />);
      expect(current(name)).toBe('page');
      for (const other of ['Job board', 'Indeed', 'Social posts'])
        if (other !== name) expect(current(other)).toBeNull();
      cleanup();
    }
  });
});
