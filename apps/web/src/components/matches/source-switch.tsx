import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button';

const ITEMS = [
  { value: 'job_board', href: '/', label: 'Job board' },
  { value: 'indeed', href: '/indeed', label: 'Indeed' },
  { value: 'posts', href: '/posts', label: 'Social posts' },
] as const;

/** Matches' sub-pages; Job board always, Indeed and Social posts when a profile has them on. */
export function SourceSwitch({
  current,
  tabs,
}: {
  current: 'job_board' | 'indeed' | 'posts';
  tabs: { indeed: boolean; posts: boolean };
}) {
  const items = ITEMS.filter(
    (item) =>
      item.value === 'job_board' ||
      (item.value === 'indeed' ? tabs.indeed : tabs.posts),
  );
  return (
    <nav aria-label="Matches source" className="flex gap-1">
      {items.map((item) => {
        const on = item.value === current;
        return (
          <Link
            key={item.value}
            href={item.href}
            aria-current={on ? 'page' : undefined}
            className={buttonVariants({
              variant: on ? 'secondary' : 'ghost',
              size: 'sm',
            })}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
