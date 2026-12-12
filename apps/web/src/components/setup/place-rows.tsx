'use client';

import { XIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldError } from '@/components/ui/field';
import { MultiPicker, Picker, type PickerOption } from '@/components/ui/picker';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  ARRANGEMENTS,
  placeKey,
  type ArrangementKey,
  type Place,
  type PlaceRow,
} from '@/lib/setup/answers';

/** A place the search offers; `value` is its `placeKey`. */
export type PlaceOption = PickerOption & { place: Place; kind: string | null };

const ARRANGEMENT_LABELS: Record<ArrangementKey, string> = {
  hybrid: 'Hybrid',
  onsite: 'On-site',
};

const kindOption = (
  place: Place,
  kind: string,
  o: PickerOption,
): PlaceOption => ({
  ...o,
  value: placeKey(place),
  detail: kind,
  kind,
  place,
});

/** Regions (no `GLOBAL`), countries and cities, each tagged with its kind. */
export function placeOptions(lists: {
  regions: PickerOption[];
  countries: PickerOption[];
  cities: PickerOption[];
}): PlaceOption[] {
  return [
    ...lists.regions
      .filter((r) => r.value !== 'GLOBAL')
      .map((r) => kindOption({ kind: 'region', code: r.value }, 'Region', r)),
    ...lists.countries.map((c) =>
      kindOption({ kind: 'country', code: c.value }, 'Country', c),
    ),
    ...lists.cities.map((c) =>
      kindOption({ kind: 'city', id: c.value }, 'City', c),
    ),
  ];
}

type Props = {
  value: PlaceRow[];
  onChange: (value: PlaceRow[]) => void;
  /** From `placeOptions`. */
  options: PlaceOption[];
  /** Form errors by path ("places", "places.1", "places.1.hybrid"). */
  errors?: Record<string, string>;
};

/**
 * The place search and one row per picked place: kind badge, label, Hybrid / On-site
 * toggles and a remove button. Stacks below `sm`.
 */
export function PlaceRows({ value, onChange, options, errors = {} }: Props) {
  const byKey = new Map(options.map((o) => [o.value, o]));
  const taken = new Set(value.map((r) => placeKey(r.place)));
  const choices = options.filter((o) => !taken.has(o.value));

  function add(key: string | null) {
    const option = key === null ? undefined : byKey.get(key);
    if (!option) return;
    onChange([...value, { place: option.place, hybrid: false, onsite: false }]);
  }

  return (
    <div className="flex flex-col gap-3">
      <Field invalid={Boolean(errors.places)} required>
        <Picker
          aria-label="Add a place"
          options={choices}
          value={null}
          onValueChange={add}
          placeholder="Search a region, country or city"
          emptyText="No place found"
          aria-invalid={errors.places ? true : undefined}
        />
        <FieldError>{errors.places}</FieldError>
      </Field>
      {value.map((row, i) => {
        const key = placeKey(row.place);
        const option = byKey.get(key);
        const label =
          option?.label ??
          (row.place.kind === 'city' ? row.place.id : row.place.code);
        const kind = option ? option.kind : null;
        const error =
          errors[`places.${i}`] ??
          errors[`places.${i}.place`] ??
          errors[`places.${i}.hybrid`] ??
          errors[`places.${i}.onsite`];
        return (
          <Field key={key} invalid={Boolean(error)}>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="flex min-w-0 items-center gap-2 sm:flex-1">
                {kind && <Badge variant="secondary">{kind}</Badge>}
                <span className="min-w-0 text-sm font-medium break-words">
                  {label}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <ToggleGroup
                  multiple
                  variant="outline"
                  size="sm"
                  aria-label={`${label} arrangements`}
                  value={ARRANGEMENTS.filter((a) => row[a])}
                  onValueChange={(next: string[]) =>
                    onChange(
                      value.map((r) =>
                        placeKey(r.place) === key
                          ? {
                              ...r,
                              hybrid: next.includes('hybrid'),
                              onsite: next.includes('onsite'),
                            }
                          : r,
                      ),
                    )
                  }
                >
                  {ARRANGEMENTS.map((a) => (
                    <ToggleGroupItem key={a} value={a}>
                      {ARRANGEMENT_LABELS[a]}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove ${label}`}
                  onClick={() =>
                    onChange(value.filter((r) => placeKey(r.place) !== key))
                  }
                >
                  <XIcon />
                </Button>
              </div>
            </div>
            <FieldError>{error}</FieldError>
          </Field>
        );
      })}
    </div>
  );
}

/**
 * Places whose remote jobs are OK too: regions and countries only (no cities, no
 * Worldwide). `options` is from `placeOptions`; the city options are left out here.
 */
export function RemoteAlsoOkPicker({
  value,
  onChange,
  options,
  error,
}: {
  value: Place[];
  onChange: (value: Place[]) => void;
  options: PlaceOption[];
  error?: string;
}) {
  const offered = options.filter((o) => o.place.kind !== 'city');
  const byKey = new Map(offered.map((o) => [o.value, o]));
  return (
    <Field invalid={Boolean(error)}>
      <MultiPicker
        aria-label="Remote jobs OK too"
        options={offered}
        value={value.map(placeKey)}
        onValueChange={(keys) =>
          onChange(
            keys.flatMap((k) => {
              const place = byKey.get(k)?.place;
              return place ? [place] : [];
            }),
          )
        }
        placeholder="Search a region or country"
        emptyText="No place found"
        aria-invalid={error ? true : undefined}
      />
      <FieldError>{error}</FieldError>
    </Field>
  );
}
