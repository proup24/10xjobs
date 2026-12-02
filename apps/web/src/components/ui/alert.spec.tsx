import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
  alertVariants,
} from './alert';
import {
  contrastRatio,
  parseThemeBlocks,
  resolveColor,
} from '../../theme/theme-css';

const css = readFileSync(
  join(__dirname, '..', '..', 'app', 'global.css'),
  'utf8',
);

function hexToRgb(hex: string): number[] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

function tint(fg: string, bg: string, alpha: number): string {
  const f = hexToRgb(fg);
  const b = hexToRgb(bg);
  return `#${f
    .map((c, i) =>
      Math.round(c * alpha + b[i] * (1 - alpha))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

describe('Alert', () => {
  it('renders the warning variant with its tint', () => {
    const cls = alertVariants({ variant: 'warning' });
    const classes = cls.split(' ');
    expect(classes).toContain('bg-warning/10');
    expect(classes).toContain('text-warning-text');
    expect(cls).not.toContain('dark:text-');
  });

  it('renders the default variant', () => {
    render(
      <Alert>
        <AlertTitle>T</AlertTitle>
        <AlertDescription>D</AlertDescription>
        <AlertAction>
          <button>Go</button>
        </AlertAction>
      </Alert>,
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('T');
    expect(alert.textContent).toContain('D');
    expect(screen.getByRole('button', { name: 'Go' })).toBeTruthy();
  });

  it('places the action in the last column with and without an icon', () => {
    const cls = alertVariants();
    expect(cls).toContain(
      'sm:has-[[data-slot=alert-action]]:grid-cols-[0_1fr_auto]',
    );
    expect(cls).toContain(
      'sm:has-[[data-slot=alert-action]]:has-[>svg]:grid-cols-[calc(var(--spacing)*4)_1fr_auto]',
    );
    render(
      <Alert>
        <AlertAction>
          <button>Go</button>
        </AlertAction>
      </Alert>,
    );
    const action = document.querySelector('[data-slot=alert-action]');
    const classes = (action?.className ?? '').split(' ');
    expect(classes).toContain('sm:col-start-3');
    expect(classes).toContain('sm:row-start-1');
    expect(classes).toContain('col-start-2');
  });

  it.each(['light', 'dark'] as const)(
    '%s warning text keeps AA over its tint',
    (mode) => {
      const vars = parseThemeBlocks(css)[mode];
      const background = resolveColor(vars, 'background');
      const base = resolveColor(vars, 'warning');
      const fg = resolveColor(vars, 'warning-text');
      const ratio = contrastRatio(fg, tint(base, background, 0.1));
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    },
  );
});
