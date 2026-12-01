'use client';

import { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { saveSendingSettings } from '@/app/(app)/preferences/sending/actions';
import { notifySaveFailed } from '@/components/setup/step-frame';
import { Button } from '@/components/ui/button';
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Switch } from '@/components/ui/switch';
import {
  DAILY_CAP_MAX,
  DAILY_CAP_MIN,
  INVALID_CAP,
  type OtherLanguages,
  type SendingSettings,
} from '@/lib/preferences/sending';

/** The typed cap as a whole number from 1 to 100, or null. */
function parseCap(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const n = Number(text.trim());
  return n >= DAILY_CAP_MIN && n <= DAILY_CAP_MAX ? n : null;
}

/** The daily limit, saved with its button. It sends the cap only, never the pause. */
export function DailyCapForm({ dailyCap }: { dailyCap: number }) {
  const router = useRouter();
  const [cap, setCap] = useState(String(dailyCap));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const value = parseCap(cap);
    if (value === null) {
      setError(INVALID_CAP);
      return;
    }
    setSaving(true);
    try {
      const r = await saveSendingSettings({ dailyCap: value });
      if (r.status === 'saved') {
        toast.success('Saved');
        router.refresh();
      } else if (r.status === 'invalid')
        setError(r.errors.dailyCap ?? INVALID_CAP);
      else notifySaveFailed();
    } catch {
      notifySaveFailed();
    } finally {
      setSaving(false);
    }
  }

  return (
    <form noValidate onSubmit={onSubmit}>
      <Field invalid={error !== null}>
        <FieldLabel htmlFor="daily-cap">Emails per day</FieldLabel>
        <FieldDescription>
          At most {DAILY_CAP_MAX}. Sending stops for the day at this number.
        </FieldDescription>
        <div className="flex gap-2">
          <Input
            id="daily-cap"
            type="number"
            inputMode="numeric"
            min={DAILY_CAP_MIN}
            max={DAILY_CAP_MAX}
            step={1}
            className="w-24"
            value={cap}
            onChange={(e) => {
              setCap(e.target.value);
              setError(null);
            }}
          />
          <Button type="submit" loading={saving}>
            Save
          </Button>
        </div>
        <FieldError>{error}</FieldError>
      </Field>
    </form>
  );
}

/**
 * The pause switch, saved as it flips and put back with a toast on a failure. It sends the
 * pause only. A burst pause shows its line until the user flips the switch: turning it
 * off is the resume. Key it on the server values so a refresh re-syncs it.
 */
export function PauseSwitch({
  paused: initial,
  pausedReason,
}: Pick<SendingSettings, 'paused' | 'pausedReason'>) {
  const router = useRouter();
  const id = useId();
  const [paused, setPaused] = useState(initial);
  const [burst, setBurst] = useState(initial && pausedReason === 'burst');

  async function onChange(next: boolean) {
    setPaused(next);
    const before = burst;
    setBurst(false);
    let saved = false;
    try {
      saved = (await saveSendingSettings({ paused: next })).status === 'saved';
    } catch {
      // Treated as a failure below.
    }
    if (saved) {
      router.refresh();
      return;
    }
    setPaused(!next);
    setBurst(before);
    notifySaveFailed();
  }

  return (
    <Field orientation="horizontal">
      <Switch
        id={id}
        checked={paused}
        onCheckedChange={(next) => void onChange(next)}
      />
      <FieldContent>
        <FieldLabel htmlFor={id}>Pause sending</FieldLabel>
        <FieldDescription>
          <span>Nothing is emailed while sending is paused.</span>
          {burst && (
            <span className="mt-1 block">
              Paused itself after an unusual number of emails. Turn this off to
              resume.
            </span>
          )}
        </FieldDescription>
      </FieldContent>
    </Field>
  );
}

const OTHER_LANGUAGES_OPTIONS: Array<{
  value: OtherLanguages;
  label: string;
  hint: string;
}> = [
  {
    value: 'translate',
    label: 'Translate my template',
    hint: "Claude translates your template into the post's language the first time it is needed. You can edit the result.",
  },
  {
    value: 'as_is',
    label: 'Use my template as is',
    hint: 'Posts in any language get your English template.',
  },
];

/**
 * What a post in another language gets, saved as it changes and put back with a toast on a
 * failure. It sends this choice only. Key it on the server value so a refresh re-syncs it.
 */
export function OtherLanguagesChoice({
  otherLanguages,
  labelledBy,
}: Pick<SendingSettings, 'otherLanguages'> & {
  /** The id of the heading that names the group. */
  labelledBy?: string;
}) {
  const router = useRouter();
  const id = useId();
  const [value, setValue] = useState<OtherLanguages>(otherLanguages);

  async function onChange(next: OtherLanguages) {
    const before = value;
    setValue(next);
    let saved = false;
    try {
      saved =
        (await saveSendingSettings({ otherLanguages: next })).status ===
        'saved';
    } catch {
      // Treated as a failure below.
    }
    if (saved) {
      router.refresh();
      return;
    }
    setValue(before);
    notifySaveFailed();
  }

  return (
    <RadioGroup
      aria-labelledby={labelledBy}
      value={value}
      onValueChange={(v) => void onChange(v as OtherLanguages)}
    >
      {OTHER_LANGUAGES_OPTIONS.map((o) => (
        <Field key={o.value} orientation="horizontal">
          <RadioGroupItem id={`${id}-${o.value}`} value={o.value} />
          <FieldContent>
            <FieldLabel htmlFor={`${id}-${o.value}`}>{o.label}</FieldLabel>
            <FieldDescription>{o.hint}</FieldDescription>
          </FieldContent>
        </Field>
      ))}
    </RadioGroup>
  );
}
