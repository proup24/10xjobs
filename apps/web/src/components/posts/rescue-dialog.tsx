'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { renderTemplate } from '@xjobs/email';
import {
  cancelHandSendAction,
  handSendAction,
  loadHandOptionsAction,
  rescuePostAction,
  undoRescueAction,
} from '@/app/(app)/actions';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { handReasonText, type HandOptions } from '@/lib/posts/hand-send';
import type { SaveResult } from '@/lib/setup/save-result';

/** What the user chose under "Also email". */
export type HandChoice = {
  address: string;
  title: string;
  profileId: string;
  profileLabel: string;
};

/** What `onConfirm` answers: saved (close), not saved (stay), or saved with a message to show. */
export type ConfirmResult = boolean | string;

const TITLE_MAX = 200;

/**
 * The "Also email" part of the rescue confirmation: off until the user ticks it, then the
 * address (they pick when the post has several), the role title (Extract's, editable only
 * when it has none), the profile whose resume goes (only with several) and the email as it
 * will be sent. An email can't be unsent, so each choice is shown before Confirm.
 */
function HandEmailFields({
  hand,
  on,
  onOn,
  address,
  onAddress,
  title,
  onTitle,
  profileId,
  onProfile,
  error,
}: {
  hand: HandOptions;
  on: boolean;
  onOn(on: boolean): void;
  address: string;
  onAddress(a: string): void;
  title: string;
  onTitle(t: string): void;
  profileId: string;
  onProfile(id: string): void;
  error: string | null;
}) {
  const id = useId();
  const several = hand.addresses.length > 1;
  const profile = hand.profiles.find((p) => p.id === profileId);
  const mail = profile
    ? renderTemplate(profile.template, {
        role: title.trim() || '[role title]',
        // A value the user hasn't given blocks the send (the database refuses it); the
        // preview says so in place of a blank.
        name: hand.values.name ?? '[missing: your name]',
        linkedin: hand.values.linkedin ?? '[missing: your LinkedIn link]',
      })
    : null;
  return (
    <FieldSet>
      <Field orientation="horizontal">
        <Checkbox
          id={`${id}-on`}
          checked={on}
          onCheckedChange={(v) => onOn(v === true)}
        />
        <FieldLabel htmlFor={`${id}-on`}>
          {several
            ? 'Also email this post from my Gmail'
            : `Also email ${hand.addresses[0]} from my Gmail`}
        </FieldLabel>
      </Field>
      {on && (
        <FieldGroup>
          <FieldDescription>
            It goes out under your name 30 seconds after you confirm, and you
            can undo it until then. An email can&apos;t be unsent after that.
          </FieldDescription>
          {several && (
            <FieldSet>
              <FieldLegend variant="label">Send to</FieldLegend>
              <RadioGroup value={address} onValueChange={onAddress}>
                {hand.addresses.map((a, i) => (
                  <Field key={a} orientation="horizontal">
                    <RadioGroupItem value={a} id={`${id}-a${i}`} />
                    <FieldLabel htmlFor={`${id}-a${i}`}>{a}</FieldLabel>
                  </Field>
                ))}
              </RadioGroup>
            </FieldSet>
          )}
          <Field>
            <FieldLabel htmlFor={`${id}-title`}>Role title</FieldLabel>
            <Input
              id={`${id}-title`}
              value={title}
              maxLength={TITLE_MAX}
              readOnly={hand.title !== null}
              onChange={(e) => onTitle(e.target.value)}
            />
          </Field>
          {hand.profiles.length > 1 && (
            <FieldSet>
              <FieldLegend variant="label">Resume to attach</FieldLegend>
              <RadioGroup value={profileId} onValueChange={onProfile}>
                {hand.profiles.map((p, i) => (
                  <Field key={p.id} orientation="horizontal">
                    <RadioGroupItem value={p.id} id={`${id}-p${i}`} />
                    <FieldLabel htmlFor={`${id}-p${i}`}>
                      {p.hasResume ? p.label : `${p.label} (no resume)`}
                    </FieldLabel>
                  </Field>
                ))}
              </RadioGroup>
            </FieldSet>
          )}
          {mail && (
            <div className="grid gap-1 rounded-md border border-input p-3 text-sm">
              <p className="font-medium">{mail.subject}</p>
              <p className="whitespace-pre-wrap">{mail.body}</p>
            </div>
          )}
          {error && <FieldError>{error}</FieldError>}
        </FieldGroup>
      )}
    </FieldSet>
  );
}

const refused = (result: SaveResult) =>
  toast.error(
    result.status === 'invalid' && result.errors._form
      ? result.errors._form
      : "Couldn't save. Try again.",
  );

async function run(call: () => Promise<SaveResult>): Promise<SaveResult> {
  try {
    return await call();
  } catch {
    return { status: 'failed' };
  }
}

/**
 * The optional note before a rescue, and (with `hand`) the option to also email the post by hand.
 * `true` from `onConfirm` closes it, `false` keeps it open, and a string keeps it open showing
 * that text (the rescue is saved; the email was refused).
 */
export function RescueDialog({
  open,
  onOpenChange,
  onConfirm,
  hand = null,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  onConfirm(
    note: string | undefined,
    hand: HandChoice | undefined,
  ): Promise<ConfirmResult>;
  /** What "Also email" offers; null hides the option. */
  hand?: HandOptions | null;
}) {
  const [note, setNote] = useState('');
  const [pending, setPending] = useState(false);
  const [emailOn, setEmailOn] = useState(false);
  const [address, setAddress] = useState('');
  const [title, setTitle] = useState('');
  const [profileId, setProfileId] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  // The choices start from the options: the only address, Extract's title, the first profile
  // with a resume (else the first).
  useEffect(() => {
    if (!hand) return;
    setAddress(hand.addresses.length === 1 ? hand.addresses[0] : '');
    setTitle(hand.title ?? '');
    setProfileId(
      (hand.profiles.find((p) => p.hasResume) ?? hand.profiles[0])?.id ?? '',
    );
  }, [hand]);

  /** The first thing wrong with the email choices, in words; null when they can be sent. */
  const problem = (): string | null => {
    if (!hand) return null;
    if (!address) return 'Pick the address to email';
    if (!title.trim() || title.trim().length > TITLE_MAX)
      return handReasonText('bad_title');
    const profile = hand.profiles.find((p) => p.id === profileId);
    if (!profile) return handReasonText('bad_profile');
    if (!profile.hasResume)
      return handReasonText('no_resume', { profileLabel: profile.label });
    return null;
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pending) return;
    const wanted = hand !== null && hand.addresses.length > 0 && emailOn;
    const wrong = wanted ? problem() : null;
    if (wrong) {
      setMessage(wrong);
      return;
    }
    setMessage(null);
    setPending(true);
    let result: ConfirmResult = false;
    try {
      const profile = hand?.profiles.find((p) => p.id === profileId);
      result = await onConfirm(
        note.trim() ? note.trim() : undefined,
        wanted && profile
          ? {
              address,
              title: title.trim(),
              profileId,
              profileLabel: profile.label,
            }
          : undefined,
      );
    } catch {
      result = false;
    } finally {
      setPending(false);
    }
    if (typeof result === 'string') {
      setMessage(result);
      return;
    }
    if (result) {
      setNote('');
      setEmailOn(false);
      onOpenChange(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent>
        <form onSubmit={submit} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Rescue this post</DialogTitle>
            <DialogDescription>
              It moves to Matches, where you can act on it.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="rescue-note">
                Why this one is for you (optional)
              </FieldLabel>
              <Textarea
                id="rescue-note"
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </Field>
          </FieldGroup>
          {hand && hand.addresses.length > 0 && (
            <HandEmailFields
              hand={hand}
              on={emailOn}
              onOn={(on) => {
                setEmailOn(on);
                setMessage(null);
              }}
              address={address}
              onAddress={setAddress}
              title={title}
              onTitle={setTitle}
              profileId={profileId}
              onProfile={setProfileId}
              error={message}
            />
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
            <Button type="submit" loading={pending}>
              Rescue
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The Rescue and Undo rescue buttons of an open post. A saved rescue closes the detail
 * (`closeHref`), reads the lists again and toasts; an undo only reads them again.
 */
export function RescueControls({
  jobId,
  mode,
  closeHref,
}: {
  jobId: string;
  mode: 'rescue' | 'undo';
  closeHref: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [hand, setHand] = useState<HandOptions | null>(null);
  // A rescue saved while its email was refused: the dialog stays open, and leaves on close.
  const rescued = useRef(false);

  // What "Also email" offers is read when the dialog opens (the post is not rescued yet).
  useEffect(() => {
    if (!open || mode !== 'rescue') return;
    let live = true;
    loadHandOptionsAction(jobId)
      .then((o) => live && setHand(o))
      .catch(() => live && setHand(null));
    return () => {
      live = false;
    };
  }, [open, mode, jobId]);

  if (mode === 'undo')
    return (
      <div>
        <Button
          variant="outline"
          loading={undoing}
          onClick={async () => {
            if (undoing) return;
            setUndoing(true);
            const result = await run(() => undoRescueAction(jobId));
            setUndoing(false);
            if (result.status === 'saved') router.refresh();
            else refused(result);
          }}
        >
          Undo rescue
        </Button>
      </div>
    );

  const leave = () => {
    router.push(closeHref);
    router.refresh();
    toast.success('Moved to Matches');
  };

  return (
    <div>
      <Button variant="outline" onClick={() => setOpen(true)}>
        Rescue
      </Button>
      <RescueDialog
        open={open}
        hand={hand}
        onOpenChange={(next) => {
          setOpen(next);
          // A rescue saved while the email was refused still leaves for the list on close.
          if (!next && rescued.current) {
            rescued.current = false;
            leave();
          }
        }}
        onConfirm={async (note, choice) => {
          const result = await run(() => rescuePostAction({ jobId, note }));
          if (result.status !== 'saved') {
            refused(result);
            return false;
          }
          if (!choice) {
            leave();
            return true;
          }
          let sent: Awaited<ReturnType<typeof handSendAction>>;
          try {
            sent = await handSendAction({
              jobId,
              address: choice.address,
              title: choice.title,
              profileId: choice.profileId,
            });
          } catch {
            sent = { ok: false, reason: 'failed' };
          }
          if (!sent.ok) {
            rescued.current = true;
            return `Rescued, but not emailed: ${handReasonText(sent.reason, {
              profileLabel: choice.profileLabel,
            })}`;
          }
          rescued.current = false;
          leave();
          toast.success(`Emailing ${choice.address} in 30s`, {
            duration: 30_000,
            action: {
              label: 'Undo',
              onClick: async () => {
                let cancelled = false;
                try {
                  cancelled = await cancelHandSendAction(sent.id);
                } catch {
                  cancelled = false;
                }
                if (cancelled) {
                  toast.success('Email cancelled');
                  router.refresh();
                } else toast.error('Too late to cancel, the email is sending');
              },
            },
          });
          return true;
        }}
      />
    </div>
  );
}
