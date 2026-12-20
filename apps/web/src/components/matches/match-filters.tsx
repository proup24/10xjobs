'use client';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { ListSort } from '@/lib/lists/keys';

type Option = { value: string; label: string };

const SORTS: Option[] = [
  { value: 'recent', label: 'Recent' },
  { value: 'top', label: 'Top' },
];

function FilterSelect({
  label,
  items,
  value,
  onChange,
}: {
  label: string;
  items: Option[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select
      items={items}
      value={value}
      onValueChange={(v) => {
        if (typeof v === 'string') onChange(v);
      }}
    >
      <SelectTrigger
        aria-label={label}
        size="sm"
        className="min-w-0 max-w-full"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * The profile, list, source and sort selects (the list options carry their counts).
 */
export function MatchFilters({
  lists,
  list,
  onList,
  profileItems,
  profile,
  onProfile,
  sourceItems,
  source,
  onSource,
  sort,
  onSort,
}: {
  /** A count is a number, or `–` while it loads. */
  lists: { value: string; label: string; count: number | string }[];
  list: string;
  onList: (list: string) => void;
  /** Null hides the profile switcher. */
  profileItems: Option[] | null;
  profile: string;
  onProfile: (value: string) => void;
  /**
   * Null hides the list, source and sort controls (a draft profile); an empty array hides only the
   * source select (a page with one source).
   */
  sourceItems: Option[] | null;
  source: string;
  onSource: (value: string) => void;
  /** Null hides the sort select (only the matches list has one). */
  sort: ListSort | null;
  onSort: (sort: ListSort) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {profileItems && (
          <FilterSelect
            label="Profile"
            items={profileItems}
            value={profile}
            onChange={onProfile}
          />
        )}
        {sourceItems && (
          <FilterSelect
            label="List"
            items={lists.map((l) => ({
              value: l.value,
              label: `${l.label} (${l.count})`,
            }))}
            value={list}
            onChange={(v) => {
              if (v !== list) onList(v);
            }}
          />
        )}
        {sourceItems && sourceItems.length > 0 && (
          <FilterSelect
            label="Source"
            items={sourceItems}
            value={source}
            onChange={onSource}
          />
        )}
        {sourceItems && sort && (
          <FilterSelect
            label="Sort"
            items={SORTS}
            value={sort}
            onChange={(v) => {
              if (v === 'recent' || v === 'top') onSort(v);
            }}
          />
        )}
      </div>
    </div>
  );
}
