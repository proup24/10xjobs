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
import { Switch } from '@/components/ui/switch';
import {
  DAILY_CAP_MAX,
  DAILY_CAP_MIN,
  INVALID_CAP,
  type SendingSettings,
} from '@/lib/preferences/sending';

type Props = {
  settings: Pick<SendingSettings, 'dailyCap' | 'paused' | 'pausedReason'>;
};

/** The typed cap as a whole number from 1 to 100, or null. */
function parseCap(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const n = Number(text.trim());
  return n >= DAILY_CAP_MIN && n <= DAILY_CAP_MAX ? n : null;
}

/**
 * The daily limit (saved with its button) and the pause switch (saved as it flips, and
 * put back with a toast on a failure). Each save sends the other setting's saved value.
 */
export function SendingSettingsForm({ settings }: Props) {
  const router = useRouter();
  const switchId = useId();
  const [savedCap, setSavedCap] = useState(settings.dailyCap);
  const [cap, setCap] = useState(String(settings.dailyCap));
  const [capError, setCapError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [paused, setPaused] = useState(settings.paused);
  // The burst line holds only until the user flips the switch: turning it off is the resume.
  const [burst, setBurst] = useState(
    settings.paused && settings.pausedReason === 'burst',
  );

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const dailyCap = parseCap(cap);
    if (dailyCap === null) {
      setCapError(INVALID_CAP);
      return;
    }
    setSaving(true);
    try {
      const r = await saveSendingSettings({ dailyCap, paused });
      if (r.status === 'saved') {
        setSavedCap(dailyCap);
        toast.success('Saved');
        router.refresh();
      } else if (r.status === 'invalid')
        setCapError(r.errors.dailyCap ?? INVALID_CAP);
      else notifySaveFailed();
    } catch {
      notifySaveFailed();
    } finally {
      setSaving(false);
    }
  }

  async function onPause(next: boolean) {
    setPaused(next);
    const before = burst;
    setBurst(false);
    let saved = false;
    try {
      const r = await saveSendingSettings({ dailyCap: savedCap, paused: next });
      saved = r.status === 'saved';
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
    <div className="flex flex-col gap-8">
      <form noValidate onSubmit={onSubmit}>
        <Field invalid={capError !== null}>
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
                setCapError(null);
              }}
            />
            <Button type="submit" loading={saving}>
              Save
            </Button>
          </div>
          <FieldError>{capError}</FieldError>
        </Field>
      </form>

      <Field orientation="horizontal">
        <Switch
          id={switchId}
          checked={paused}
          onCheckedChange={(next) => void onPause(next)}
        />
        <FieldContent>
          <FieldLabel htmlFor={switchId}>Pause sending</FieldLabel>
          <FieldDescription>
            <span>Nothing is emailed while sending is paused.</span>
            {burst && (
              <span className="mt-1 block">
                Paused itself after an unusual number of emails. Turn this off
                to resume.
              </span>
            )}
          </FieldDescription>
        </FieldContent>
      </Field>
    </div>
  );
}
