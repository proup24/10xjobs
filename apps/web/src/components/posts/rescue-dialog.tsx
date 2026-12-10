'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { renderTemplate } from '@xjobs/email';
import {
  cancelHandSendAction,
  handSendAction,
  loadHandOptionsAction,
  rescuePostAction,
  undoRescueAction,
} from '@/app/(app)/actions';
import { Alert, AlertDescription } from '@/components/ui/alert';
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
import {
  handBlocked,
  handEmailText,
  handMissing,
  handReasonText,
  mergeWarnings,
  sendWarnings,
  warningText,
  type CancelResult,
  type HandEmail,
  type HandOffer,
  type HandWarning,
  type WarningCode,
} from '@/lib/posts/hand-send';
import { dropJob, invalidateAfterDecision } from '@/lib/lists/cache-edits';
import { emailEnvKey } from '@/lib/lists/keys';
import type { SaveResult } from '@/lib/setup/save-result';

/** What the user chose under "Also email". */
export type HandChoice = {
  address: string;
  title: string;
  profileId: string;
  profileLabel: string;
};

/**
 * What `onConfirm` answers: saved (close), not saved (stay), saved with a message to show, or
 * saved with warnings the email needs confirmed (stay and ask).
 */
export type ConfirmResult = boolean | string | { warnings: HandWarning[] };

const TITLE_MAX = 200;

/** Undo of a hand email (the toast, or Cancel email on the detail), and what it says. */
export async function cancelHand(id: string): Promise<CancelResult> {
  let result: CancelResult;
  try {
    result = await cancelHandSendAction(id);
  } catch {
    result = 'failed';
  }
  if (result === 'cancelled') toast.success('Email cancelled');
  else if (result === 'too_late')
    toast.error('Too late to cancel, the email is sending');
  else toast.error("Couldn't cancel, try again");
  return result;
}

/**
 * The address, title and profile of a hand email, and what is wrong with them. They start from
 * the options: the only address, Extract's title, the first profile with a resume (else the
 * first). No options (the dialog closed) leaves them as they are.
 */
export function useHandChoice(hand: HandOffer | null) {
  const [address, setAddress] = useState('');
  const [title, setTitle] = useState('');
  const [profileId, setProfileId] = useState('');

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
    return handMissing(
      profile.template,
      hand.values,
      hand.missing,
      hand.company,
    );
  };

  return {
    address,
    setAddress,
    title,
    setTitle,
    profileId,
    setProfileId,
    problem,
  };
}

/**
 * The "Also email" part of the rescue confirmation: off until the user ticks it, then the
 * address (they pick when the post has several), the role title (Extract's, editable only
 * when it has none), the profile whose resume goes (only with several) and the email as it
 * will be sent, with its From, To and attachment. An email can't be unsent, so each choice is
 * shown before Confirm. While sending is off or paused, the option
 * is shown off with the reason, and Confirm only rescues. With `optional` false (Email by
 * hand) there is no checkbox: the fields are always on, unless sending is off or paused.
 */
export function HandEmailFields({
  hand,
  blocked,
  optional = true,
  on = false,
  onOn,
  address,
  onAddress,
  title,
  onTitle,
  profileId,
  onProfile,
  error,
}: {
  hand: HandOffer;
  /** Why no email can go now (the option is off); null when it can. */
  blocked: string | null;
  /** True (the default): an "Also email" checkbox turns the fields on; false: always on. */
  optional?: boolean;
  on?: boolean;
  onOn?(on: boolean): void;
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
        company: hand.company?.trim() ?? '',
        // Written per post by a later task; its optional part drops until then.
        fit: '',
      })
    : null;
  const about = hand.title ? ` about ${hand.title}` : '';
  const shown = (on || !optional) && !blocked;
  return (
    <FieldSet>
      {optional && (
        <Field
          orientation="horizontal"
          data-disabled={blocked ? true : undefined}
        >
          <Checkbox
            id={`${id}-on`}
            checked={on && !blocked}
            disabled={blocked !== null}
            onCheckedChange={(v) => onOn?.(v === true)}
          />
          <FieldLabel htmlFor={`${id}-on`}>
            {several
              ? `Also email this post${about} from my Gmail`
              : `Also email ${hand.addresses[0]}${about} from my Gmail`}
          </FieldLabel>
        </Field>
      )}
      {blocked && <FieldDescription>{blocked}</FieldDescription>}
      {shown && (
        <FieldGroup>
          <FieldDescription>
            It goes out under your name 30 seconds after you{' '}
            {optional ? 'confirm' : 'press Send'}, and you can undo it until
            then. An email can&apos;t be unsent after that.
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
          {mail && profile && (
            <div className="grid gap-1 rounded-md border border-border p-3 text-sm">
              <p className="text-muted-foreground">
                From: {hand.from ?? 'your Gmail'}
              </p>
              <p className="text-muted-foreground">
                To: {address || '[pick an address]'}
              </p>
              <p className="font-medium">{mail.subject}</p>
              <p className="whitespace-pre-wrap">{mail.body}</p>
              <p className="text-muted-foreground">
                {profile.resumeFilename
                  ? `Attached: ${profile.resumeFilename}`
                  : 'No resume attached'}
              </p>
            </div>
          )}
          {error && <FieldError>{error}</FieldError>}
        </FieldGroup>
      )}
    </FieldSet>
  );
}

/** The warnings a hand send answered with, one line each, above the dialog's buttons. */
export function HandWarnings({ warnings }: { warnings: HandWarning[] }) {
  if (warnings.length === 0) return null;
  return (
    <Alert variant="warning">
      {warnings.map((w) => (
        <AlertDescription key={w.code}>{warningText(w)}</AlertDescription>
      ))}
    </Alert>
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
  /** `confirm` holds the warnings the user saw and sends anyway. */
  onConfirm(
    note: string | undefined,
    hand: HandChoice | undefined,
    confirm: WarningCode[],
  ): Promise<ConfirmResult>;
  /** What "Also email" offers; null hides the option. */
  hand?: HandOffer | null;
}) {
  const [note, setNote] = useState('');
  const [pending, setPending] = useState(false);
  const [emailOn, setEmailOn] = useState(false);
  const {
    address,
    setAddress,
    title,
    setTitle,
    profileId,
    setProfileId,
    problem,
  } = useHandChoice(hand);
  const [message, setMessage] = useState<string | null>(null);
  // The warnings shown: the next confirm sends the email anyway. A change to the email clears them.
  const [warnings, setWarnings] = useState<HandWarning[]>([]);
  const blocked = hand ? handBlocked(hand) : null;
  const wanted =
    hand !== null && hand.addresses.length > 0 && emailOn && blocked === null;
  const asking = wanted && warnings.length > 0;
  const edit =
    <T,>(set: (v: T) => void, current: T) =>
    (v: T) => {
      if (v !== current) setWarnings([]);
      set(v);
    };

  // No options (the dialog closed): the email starts unticked.
  useEffect(() => {
    if (hand) return;
    setEmailOn(false);
    setMessage(null);
    setWarnings([]);
  }, [hand]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pending) return;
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
        asking ? warnings.map((w) => w.code) : [],
      );
    } catch {
      result = false;
    } finally {
      setPending(false);
    }
    if (typeof result === 'object') {
      setWarnings(mergeWarnings(asking ? warnings : [], result.warnings));
      return;
    }
    if (typeof result === 'string') {
      setWarnings([]);
      setMessage(result);
      return;
    }
    if (result) {
      setNote('');
      setEmailOn(false);
      setWarnings([]);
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
              blocked={blocked}
              on={emailOn}
              onOn={(on) => {
                setEmailOn(on);
                setMessage(null);
                setWarnings([]);
              }}
              address={address}
              onAddress={edit(setAddress, address)}
              title={title}
              onTitle={edit(setTitle, title)}
              profileId={profileId}
              onProfile={edit(setProfileId, profileId)}
              error={message}
            />
          )}
          {asking && <HandWarnings warnings={warnings} />}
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
              {asking
                ? 'Rescue and email anyway'
                : wanted
                  ? 'Rescue and email'
                  : 'Rescue'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The Rescue and Undo rescue buttons of an open post. A saved rescue closes the detail
 * (`onClose`), invalidates the posts lists and toasts; an undo only invalidates them.
 */
export function RescueControls({
  jobId,
  mode,
  onClose,
}: {
  jobId: string;
  mode: 'rescue' | 'undo';
  /** Closes the open post (the page keeps it in the URL). */
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const invalidate = () => invalidateAfterDecision(qc, 'posts', jobId);
  const [open, setOpen] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [hand, setHand] = useState<HandOffer | null>(null);
  // A rescue saved while its email was refused or warned: the dialog stays open, a second
  // confirm only sends, and a close leaves for the list.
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
            if (result.status === 'saved') {
              // The post leaves Matches; a later page keeps it after a page-one refetch.
              dropJob(qc, 'posts', jobId, ['matches', 'held']);
              void invalidate();
            } else refused(result);
          }}
        >
          Undo rescue
        </Button>
      </div>
    );

  // `emailed`: an email was queued, so the role lands in Held, being emailed, not in Matches.
  const leave = (emailed = false) => {
    onClose();
    // The post leaves the list it was rescued from (Held included, and any other but Matches), on any page.
    dropJob(qc, 'posts', jobId, ['review', 'disqualified', 'junk', 'held']);
    void invalidate();
    toast.success(emailed ? 'In Held, being emailed' : 'Moved to Matches');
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
          // A reopen reads the options again; until then nothing resets the user's picks.
          if (!next) setHand(null);
          // A rescue saved while the email was refused still leaves for the list on close.
          if (!next && rescued.current) {
            rescued.current = false;
            leave();
          }
        }}
        onConfirm={async (note, choice, confirm) => {
          if (!rescued.current) {
            const result = await run(() => rescuePostAction({ jobId, note }));
            if (result.status !== 'saved') {
              refused(result);
              return false;
            }
          }
          if (!choice) {
            // A rescue saved earlier (a refused or warned email) leaves here, not again on close.
            rescued.current = false;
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
              confirm,
            });
          } catch {
            sent = { ok: false, reason: 'failed' };
          }
          if (!sent.ok) {
            rescued.current = true;
            const warnings = sendWarnings(sent);
            if (warnings) return { warnings };
            return `Rescued, but not emailed: ${handReasonText(sent.reason, {
              profileLabel: choice.profileLabel,
            })}`;
          }
          rescued.current = false;
          // The new send words the other posts' email reasons (same address today, same role).
          void qc.invalidateQueries({ queryKey: emailEnvKey() });
          leave(true);
          toast.success(`Emailing ${choice.address} in 30s`, {
            duration: 30_000,
            action: {
              label: 'Undo',
              onClick: async () => {
                if ((await cancelHand(sent.id)) === 'cancelled') {
                  // The role was in Held while its email was live; cancelled, it goes back to
                  // Matches: read the lists (and the job) again.
                  void invalidate();
                  void qc.invalidateQueries({ queryKey: emailEnvKey() });
                }
              },
            },
          });
          return true;
        }}
      />
    </div>
  );
}

/**
 * What became of a rescued post's hand email, under its rescue controls; while it is still
 * pending (the 30 second window), a Cancel email button next to it.
 */
export function HandEmailStatus({ email }: { email: HandEmail }) {
  const qc = useQueryClient();
  const [cancelling, setCancelling] = useState(false);
  const text = handEmailText(email);
  if (!text) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className="text-sm text-muted-foreground">{text}</p>
      {email.status === 'pending' && (
        <Button
          variant="outline"
          size="sm"
          loading={cancelling}
          onClick={async () => {
            if (cancelling) return;
            setCancelling(true);
            const result = await cancelHand(email.id);
            setCancelling(false);
            // The open post's detail shows the email, and its role is back on Matches: read the
            // posts details, lists and counts again.
            if (result === 'cancelled') {
              void qc.invalidateQueries({
                predicate: ({ queryKey: k }) =>
                  k[1] === 'posts' &&
                  (k[0] === 'job' || k[0] === 'list' || k[0] === 'counts'),
              });
              void qc.invalidateQueries({ queryKey: emailEnvKey() });
            }
          }}
        >
          Cancel email
        </Button>
      )}
    </div>
  );
}
