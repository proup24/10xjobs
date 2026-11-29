'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  blockAddress,
  unblockAddress,
} from '@/app/(app)/preferences/sending/actions';
import { notifySaveFailed } from '@/components/setup/step-frame';
import { Button } from '@/components/ui/button';
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { formatDay } from '@/lib/dates';
import type { BlockedAddress } from '@/lib/preferences/sending';

/** The addresses never emailed: a field to add one, and the list with Unblock. */
export function BlockedAddressesSection({
  addresses,
}: {
  addresses: BlockedAddress[];
}) {
  const router = useRouter();
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function run(
    id: string,
    action: () => ReturnType<typeof blockAddress>,
    onSaved?: () => void,
  ) {
    setBusy(id);
    try {
      const r = await action();
      if (r.status === 'saved') {
        onSaved?.();
        router.refresh();
      } else if (r.status === 'invalid') {
        setError(r.errors._form ?? "Couldn't save. Try again.");
      } else notifySaveFailed();
    } catch {
      notifySaveFailed();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          void run(
            'block',
            () => blockAddress(address),
            () => setAddress(''),
          );
        }}
      >
        <Field invalid={error !== null}>
          <FieldLabel htmlFor="blocked-address">Email address</FieldLabel>
          <div className="flex gap-2">
            <Input
              id="blocked-address"
              type="email"
              inputMode="email"
              autoComplete="off"
              spellCheck={false}
              placeholder="jobs@company.com"
              value={address}
              onChange={(e) => {
                setAddress(e.target.value);
                setError(null);
              }}
            />
            <Button type="submit" loading={busy === 'block'}>
              Block
            </Button>
          </div>
          <FieldError>{error}</FieldError>
        </Field>
      </form>

      {addresses.length > 0 && (
        <ul className="flex flex-col divide-y divide-border">
          {addresses.map((a) => (
            <li
              key={a.id}
              className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-2"
            >
              <span className="min-w-0 flex-1 break-all font-medium">
                {a.address}
              </span>
              <time
                dateTime={a.createdAt}
                className="shrink-0 text-muted-foreground"
              >
                {formatDay(a.createdAt)}
              </time>
              <Button
                variant="outline"
                size="sm"
                aria-label={`Unblock ${a.address}`}
                loading={busy === a.id}
                onClick={() => void run(a.id, () => unblockAddress(a.id))}
              >
                Unblock
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
