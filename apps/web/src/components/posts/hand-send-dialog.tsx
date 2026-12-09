'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { handSendAction, loadHandOptionsAction } from '@/app/(app)/actions';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  handBlocked,
  handReasonText,
  mergeWarnings,
  sendWarnings,
  type HandOffer,
  type HandWarning,
} from '@/lib/posts/hand-send';
import type { Covering } from '@/lib/posts/email-reason';
import { emailEnvKey } from '@/lib/lists/keys';
import {
  cancelHand,
  HandEmailFields,
  HandWarnings,
  useHandChoice,
} from './rescue-dialog';

/**
 * Email by hand: a Matches or Held role the send fit holds back (its location unconfirmed or its
 * main technology not in the user's skills), or an approved unsure hiring post (`unsure`: the
 * dialog says the system isn't sure, and the Send is the user's say-so), sent from the user's
 * Gmail without a rescue. The options are read when the dialog opens; the email goes 30 seconds
 * after Send, with Undo in the toast. What the lists do then is `onSent`'s (`handSent`).
 * A warning (the role is covered by another email, the address was emailed) is shown and Send
 * reads Send anyway: the next Send confirms it. A change to the email clears the warnings.
 */
export function HandSendControls({
  jobId,
  onSent,
  covering,
  unsure = false,
}: {
  jobId: string;
  onSent?: (jobId: string) => Promise<() => Promise<void>>;
  /** The email that covers this role: the button then reads Send anyway…. */
  covering?: Covering | null;
  /** An approved post the system isn't sure is hiring: the dialog asks before Send. */
  unsure?: boolean;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  // undefined while the options load; null when the role can't be emailed by hand.
  const [hand, setHand] = useState<HandOffer | null | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const initial = (): HandWarning[] =>
    covering ? [{ code: 'covered', covering }] : [];
  const [warnings, setWarnings] = useState<HandWarning[]>(initial);
  const choice = useHandChoice(hand ?? null);
  const edit =
    <T,>(set: (v: T) => void, current: T) =>
    (v: T) => {
      if (v !== current) setWarnings([]);
      set(v);
    };
  const blocked = hand ? handBlocked(hand) : null;
  const sendable = Boolean(hand && hand.addresses.length > 0 && !blocked);

  useEffect(() => {
    if (!open) return;
    let live = true;
    loadHandOptionsAction(jobId)
      .then((o) => live && setHand(o))
      .catch(() => live && setHand(null));
    return () => {
      live = false;
    };
  }, [open, jobId]);

  const onOpenChange = (next: boolean) => {
    if (pending) return;
    setOpen(next);
    // A reopen reads the options again, and starts from the covering email's warning.
    if (next) setWarnings(initial());
    else {
      setHand(undefined);
      setMessage(null);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pending || !hand || !sendable) return;
    const wrong = choice.problem();
    if (wrong) {
      setMessage(wrong);
      return;
    }
    setMessage(null);
    const { address, profileId } = choice;
    const title = choice.title.trim();
    const profileLabel = hand.profiles.find((p) => p.id === profileId)?.label;
    setPending(true);
    let sent: Awaited<ReturnType<typeof handSendAction>>;
    try {
      sent = await handSendAction({
        jobId,
        address,
        title,
        profileId,
        confirm: warnings.map((w) => w.code),
      });
    } catch {
      sent = { ok: false, reason: 'failed' };
    } finally {
      setPending(false);
    }
    if (!sent.ok) {
      const answered = sendWarnings(sent);
      if (answered) {
        setWarnings(mergeWarnings(warnings, answered));
        return;
      }
      setWarnings([]);
      // Without a rescue, a role that stopped matching is refused as not rescued. A covered role
      // can be refused so too when its covering email is undone meanwhile, though it still
      // matches: then the words stay neutral.
      setMessage(
        sent.reason === 'not_rescued' && covering
          ? 'This post can no longer be emailed from here'
          : handReasonText(
              sent.reason === 'not_rescued' ? 'not_qualified' : sent.reason,
              { profileLabel },
            ),
      );
      return;
    }
    setOpen(false);
    setHand(undefined);
    void qc.invalidateQueries({ queryKey: emailEnvKey() });
    const putBack = await onSent?.(jobId);
    toast.success(`Emailing ${address} in 30s`, {
      duration: 30_000,
      action: {
        label: 'Undo',
        onClick: async () => {
          if ((await cancelHand(sent.id)) === 'cancelled') {
            void putBack?.();
            void qc.invalidateQueries({ queryKey: emailEnvKey() });
          }
        },
      },
    });
  };

  return (
    <div>
      <Button variant="outline" onClick={() => onOpenChange(true)}>
        {covering ? 'Send anyway…' : 'Email by hand'}
      </Button>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
          <form onSubmit={submit} noValidate className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Email this role</DialogTitle>
              <DialogDescription>
                {hand === undefined
                  ? 'Reading your email options…'
                  : hand === null || hand.addresses.length === 0
                    ? "This role can't be emailed by hand now"
                    : 'It goes from your Gmail, with your resume attached.'}
              </DialogDescription>
            </DialogHeader>
            {hand && hand.addresses.length > 0 && (
              <HandEmailFields
                hand={hand}
                blocked={blocked}
                optional={false}
                address={choice.address}
                onAddress={edit(choice.setAddress, choice.address)}
                title={choice.title}
                onTitle={edit(choice.setTitle, choice.title)}
                profileId={choice.profileId}
                onProfile={edit(choice.setProfileId, choice.profileId)}
                error={message}
              />
            )}
            {hand && hand.addresses.length > 0 && (
              <HandWarnings warnings={warnings} />
            )}
            {unsure && hand && hand.addresses.length > 0 && (
              <Alert variant="warning">
                <AlertDescription>
                  The system isn&apos;t sure this post is hiring. Send anyway?
                </AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button type="submit" loading={pending} disabled={!sendable}>
                {warnings.length > 0 ? 'Send anyway' : 'Send'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
