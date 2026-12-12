import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TechAnswer } from '@/lib/setup/answers';
import { TechRows } from './tech-rows';

afterEach(cleanup);

const OPTIONS = [
  { value: 'postgresql', label: 'PostgreSQL', searchable: true },
  { value: 'react', label: 'React', searchable: true },
  { value: 'typescript', label: 'TypeScript', searchable: true },
  { value: 'saas', label: 'SaaS', searchable: false },
];

const tech = (code: string, patch: Partial<TechAnswer> = {}): TechAnswer => ({
  code,
  main: false,
  ...patch,
});

function setup(value: TechAnswer[], errors: Record<string, string> = {}) {
  const onChange = vi.fn();
  render(
    <TechRows
      value={value}
      onChange={onChange}
      options={OPTIONS}
      errors={errors}
    />,
  );
  return { onChange };
}

describe('TechRows', () => {
  it('shows each tech by label with a main-stack switch and a remove button', () => {
    const { onChange } = setup([tech('postgresql')]);
    expect(screen.getByText('PostgreSQL')).toBeTruthy();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove PostgreSQL' }));
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it('switching a tech to main stack reports main: true', () => {
    const { onChange } = setup([tech('postgresql'), tech('react')]);
    fireEvent.click(
      screen.getByRole('switch', { name: 'PostgreSQL main stack' }),
    );
    expect(onChange).toHaveBeenCalledWith([
      tech('postgresql', { main: true }),
      tech('react'),
    ]);
  });

  it('shows a main tech as on', () => {
    setup([tech('postgresql', { main: true })]);
    expect(
      screen
        .getByRole('switch', { name: 'PostgreSQL main stack' })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('has no search star on any tech', () => {
    setup([tech('postgresql'), tech('saas')]);
    expect(screen.queryByRole('button', { name: /search for/i })).toBeNull();
  });

  it('a row error is shown on its row', () => {
    setup([tech('postgresql')], {
      'techs.0.code': 'This tech is already listed',
    });
    expect(screen.getByText('This tech is already listed')).toBeTruthy();
  });
});
