'use client';

import { useId } from 'react';
import { PlusIcon, XIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Field,
  FieldError,
  FieldDescription,
  FieldLabel,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Picker, type PickerOption } from '@/components/ui/picker';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { TermsAnswers } from '@/lib/setup/answers';

export type SalaryPeriod = NonNullable<TermsAnswers['salary']>['period'];

/** The salary as the form holds it; null while collapsed (no salary range). */
export type SalaryDraft = {
  min: string;
  max: string;
  currency: string | null;
  period: SalaryPeriod | null;
} | null;

const PERIODS = [
  { value: 'hour', label: 'Hour' },
  { value: 'day', label: 'Day' },
  { value: 'month', label: 'Month' },
  { value: 'year', label: 'Year' },
] as const;

type Props = {
  value: SalaryDraft;
  onChange: (value: SalaryDraft) => void;
  currencies: PickerOption[];
  /** Form errors by path ("salary.min", "salary.currency", "salary.period"). */
  errors?: Record<string, string>;
};

/** Optional salary range: collapsed under a button; open, a minimum and a maximum, a currency and a period. */
export function SalaryFields({
  value,
  onChange,
  currencies,
  errors = {},
}: Props) {
  const ids = useId();
  if (value === null) {
    return (
      <Button
        type="button"
        variant="dashed"
        className="self-start"
        onClick={() =>
          onChange({ max: '', min: '', currency: null, period: null })
        }
      >
        <PlusIcon />
        Add a salary range
      </Button>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">Salary range</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Remove salary range"
          onClick={() => onChange(null)}
        >
          <XIcon />
        </Button>
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <Field invalid={Boolean(errors['salary.min'])} className="sm:w-40">
          <FieldLabel htmlFor={`${ids}-min`}>Minimum</FieldLabel>
          <Input
            id={`${ids}-min`}
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={value.min}
            onChange={(e) => onChange({ ...value, min: e.target.value })}
          />
          <FieldError>{errors['salary.min']}</FieldError>
        </Field>
        <Field invalid={Boolean(errors['salary.max'])} className="sm:w-40">
          <FieldLabel htmlFor={`${ids}-max`}>Maximum</FieldLabel>
          <Input
            id={`${ids}-max`}
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={value.max}
            onChange={(e) => onChange({ ...value, max: e.target.value })}
          />
          <FieldDescription>
            Jobs paying well above this are left out. Leave it empty for no
            limit.
          </FieldDescription>
          <FieldError>{errors['salary.max']}</FieldError>
        </Field>
        <Field
          invalid={Boolean(errors['salary.currency'])}
          className="sm:flex-1"
        >
          <FieldLabel htmlFor={`${ids}-currency`}>Currency</FieldLabel>
          <Picker
            id={`${ids}-currency`}
            aria-label="Salary currency"
            options={currencies}
            value={value.currency}
            onValueChange={(currency) => onChange({ ...value, currency })}
            placeholder="Search currencies"
            emptyText="No currency found"
            aria-invalid={errors['salary.currency'] ? true : undefined}
          />
          <FieldError>{errors['salary.currency']}</FieldError>
        </Field>
        <Field invalid={Boolean(errors['salary.period'])} className="sm:w-32">
          <FieldLabel htmlFor={`${ids}-period`}>Per</FieldLabel>
          <Select
            items={PERIODS}
            value={value.period}
            onValueChange={(period) =>
              period && onChange({ ...value, period: period as SalaryPeriod })
            }
          >
            <SelectTrigger
              id={`${ids}-period`}
              aria-label="Per"
              className="w-full"
            >
              <SelectValue placeholder="Period" />
            </SelectTrigger>
            <SelectContent>
              {PERIODS.map((p) => (
                <SelectItem key={p.value} value={p.value}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError>{errors['salary.period']}</FieldError>
        </Field>
      </div>
    </div>
  );
}
