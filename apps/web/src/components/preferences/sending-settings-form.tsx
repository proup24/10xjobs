'use client';

import { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { saveSendingSettings } from '@/app/(app)/preferences/sending/actions';
import { notifySaveFailed } from '@/components/setup/step-frame';
import { TriangleAlertIcon } from 'lucide-react';
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  DAILY_CAP_MAX,
  DAILY_CAP_MIN,
  INVALID_CAP,
  type OtherLanguages,
  type SendingSettings,
} from '@/lib/preferences/sending';
import { formatDay } from '@/lib/dates';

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
 * The pause, saved with its own button. Sending on: a button that asks to confirm. Paused
 * (whatever the reason): an amber notice with a Resume button. It sends the pause only.
 * Key it on the server values so a refresh re-syncs it.
 */
export function PauseSection({
  paused: initial,
  pausedAt,
}: Pick<SendingSettings, 'paused' | 'pausedAt'>) {
  const router = useRouter();
  const [paused, setPaused] = useState(initial);
  const [saving, setSaving] = useState(false);

  async function save(next: boolean) {
    setSaving(true);
    let saved = false;
    try {
      saved = (await saveSendingSettings({ paused: next })).status === 'saved';
    } catch {
      // Treated as a failure below.
    } finally {
      setSaving(false);
    }
    if (!saved) {
      notifySaveFailed();
      return;
    }
    setPaused(next);
    toast.success(next ? 'Sending paused' : 'Sending resumed');
    router.refresh();
  }

  if (!paused)
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-muted-foreground">
          Emails go out from your Gmail as posts qualify.
        </p>
        <ConfirmDialog
          trigger={<Button variant="outline">Pause sending</Button>}
          title="Pause sending?"
          description="Nothing is emailed until you resume. Emails waiting now stay queued."
          confirmLabel="Pause sending"
          onConfirm={() => save(true)}
        />
      </div>
    );

  return (
    <Alert variant="warning" role="status">
      <TriangleAlertIcon />
      <AlertTitle>Sending is paused</AlertTitle>
      <AlertDescription>
        <p>Nothing is emailed until you resume.</p>
        {initial && pausedAt && <p>Paused on {formatDay(pausedAt)}.</p>}
      </AlertDescription>
      <AlertAction>
        <Button
          variant="outline"
          size="sm"
          loading={saving}
          onClick={() => void save(false)}
        >
          Resume
        </Button>
      </AlertAction>
    </Alert>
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
