'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { saveProfileOrder } from '@/app/(app)/preferences/sending/actions';
import { notifySaveFailed } from '@/components/setup/step-frame';
import { Button } from '@/components/ui/button';

export type OrderedProfile = { id: string; label: string };

/**
 * The published profiles in sending order, each with up and down buttons. A move shows at
 * once and saves; a failed save puts the order back with a toast.
 */
export function ProfileOrder({ profiles }: { profiles: OrderedProfile[] }) {
  const router = useRouter();
  const [order, setOrder] = useState(profiles);
  const [busy, setBusy] = useState(false);

  async function move(index: number, by: -1 | 1) {
    const target = index + by;
    if (target < 0 || target >= order.length) return;
    const before = order;
    const next = [...order];
    [next[index], next[target]] = [next[target], next[index]];
    setOrder(next);
    setBusy(true);
    let saved = false;
    try {
      const r = await saveProfileOrder(next.map((p) => p.id));
      saved = r.status === 'saved';
    } catch {
      // Treated as a failure below.
    } finally {
      setBusy(false);
    }
    if (saved) router.refresh();
    else {
      setOrder(before);
      notifySaveFailed();
    }
  }

  if (order.length === 0)
    return <p className="text-muted-foreground">No published profiles yet.</p>;

  return (
    <ol className="flex flex-col divide-y divide-border">
      {order.map((p, i) => (
        <li key={p.id} className="flex items-center gap-2 py-2">
          <span className="min-w-0 flex-1 break-words">{p.label}</span>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={`Move ${p.label} up`}
            disabled={busy || i === 0}
            onClick={() => void move(i, -1)}
          >
            <ArrowUp aria-hidden />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={`Move ${p.label} down`}
            disabled={busy || i === order.length - 1}
            onClick={() => void move(i, 1)}
          >
            <ArrowDown aria-hidden />
          </Button>
        </li>
      ))}
    </ol>
  );
}
