'use client';

import { useCallback, useEffect, useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  DEFAULT_TEMPLATE,
  renderTemplate,
  requiredPlaceholders,
  validateTemplate,
  type Placeholder,
  type Template,
} from '@xjobs/email';
import {
  clearProfileTemplate,
  copyTemplateToProfile,
  saveTemplate,
} from '@/app/(app)/preferences/email-template/actions';
import { notifySaveFailed } from '@/components/setup/step-frame';
import { useDirty } from '@/components/setup/use-dirty';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Code, TextLink } from '@/components/ui/text';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import {
  BASE_LANGUAGE,
  previewFill,
  type LanguageTemplate,
  type PreviewValues,
  type TemplateSource,
} from '@/lib/preferences/email-template';
import { SECTION_TITLES } from '@/lib/preferences/titles';
import type { SaveResult } from '@/lib/setup/save-result';
import { Section, type SectionFormProps } from './section';

const MEANINGS: Record<Placeholder, string> = {
  role: "the role's title from the post",
  name: 'your name',
  linkedin: 'your LinkedIn link',
  company: 'The company, when the post names it',
  fit: 'One line on why you fit, written per post',
};

const USER_PAGE = '/preferences/email-template';

/** What each placeholder becomes. */
function PlaceholderList() {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-foreground">
        These are filled in for each email:
      </p>
      <ul className="flex flex-col gap-1">
        {(Object.keys(MEANINGS) as Placeholder[]).map((p) => (
          <li key={p}>
            <Code>{`{${p}}`}</Code>: <span>{MEANINGS[p]}</span>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">
        Wrap text in <Code>{'[[ ]]'}</Code> to drop it when a placeholder inside
        has no value, such as <Code>{'[[ at {company}]]'}</Code>. A part sits on
        one line, and the fit line must sit inside one.
      </p>
    </div>
  );
}

/**
 * The template as an email reads, rendered with the same function the sender uses. A
 * value the user hasn't given shows as a "[missing: …]" marker. The name is set during
 * setup, so only the LinkedIn link gets a pointer to Contacts.
 */
function TemplatePreview({
  template,
  preview,
  level,
}: {
  template: Template;
  preview: PreviewValues;
  /** One below the heading the preview sits under. */
  level: 3 | 4;
}) {
  const Heading = level === 3 ? 'h3' : 'h4';
  const headingId = useId();
  // As the sender: a missing name or link holds the email only outside [[ ]]; inside a part
  // it just drops the part, so the preview shows no marker there.
  const used = requiredPlaceholders(template);
  const fill = previewFill(preview);
  if (!used.includes('name') && preview.name === null) fill.name = '';
  if (!used.includes('linkedin') && preview.linkedin === null)
    fill.linkedin = '';
  const rendered = renderTemplate(template, fill);
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <Heading id={headingId} className="text-title-5">
        Preview
      </Heading>
      <Card size="sm">
        <CardContent className="flex flex-col gap-3">
          <p className="font-medium break-words">{rendered.subject}</p>
          <p className="break-words whitespace-pre-wrap">{rendered.body}</p>
        </CardContent>
      </Card>
      {used.includes('name') && preview.name === null && (
        <p className="text-muted-foreground">
          Your name isn&apos;t set, so emails can&apos;t be signed.
        </p>
      )}
      {used.includes('linkedin') && preview.linkedin === null && (
        <p className="text-muted-foreground">
          Add your LinkedIn link in{' '}
          <TextLink href="/preferences/contacts">Contacts</TextLink>.
        </p>
      )}
    </section>
  );
}

type FormProps = SectionFormProps & {
  profileId: string | null;
  previewLevel: 3 | 4;
  language: string;
  template: Template;
  /** Claude's translation, not yet edited by the user. */
  translated: boolean;
  preview: PreviewValues;
};

/** The subject and body, checked with `validateTemplate` before the save. */
function TemplateForm({
  formId,
  onStatusChange,
  onDirtyChange,
  onSaved,
  profileId,
  language,
  template,
  translated,
  preview,
  previewLevel,
}: FormProps) {
  const ids = useId();
  const [subject, setSubject] = useState(template.subject);
  const [body, setBody] = useState(template.body);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const formError = errors._form;
  useEffect(() => {
    onStatusChange({ pending, formError });
  }, [pending, formError, onStatusChange]);
  const { dirty, markClean, snapshot } = useDirty({ subject, body });
  useEffect(() => {
    onDirtyChange(dirty);
    // Switching language remounts the form: the old one's edits are gone, so it is clean.
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const t = { subject, body };
    const check = validateTemplate(t);
    if (!check.ok) {
      setErrors({ [check.field]: check.message });
      return;
    }
    setErrors({});
    setPending(true);
    let result: SaveResult;
    try {
      result = await saveTemplate(profileId, t, language);
    } catch {
      result = { status: 'failed' };
    }
    setPending(false);
    if (result.status === 'saved') {
      markClean(snapshot);
      onSaved();
    } else if (result.status === 'invalid') setErrors(result.errors);
    else notifySaveFailed();
  }

  return (
    <form
      id={formId}
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-8"
    >
      <FieldGroup>
        {translated && (
          <p className="text-muted-foreground">
            Translated by Claude, edit to make it yours
          </p>
        )}
        <Field invalid={Boolean(errors.subject)} required>
          <FieldLabel htmlFor={`${ids}-subject`}>Subject</FieldLabel>
          <Input
            id={`${ids}-subject`}
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
          />
          <FieldError>{errors.subject}</FieldError>
        </Field>
        <Field invalid={Boolean(errors.body)} required>
          <FieldLabel htmlFor={`${ids}-body`}>Body</FieldLabel>
          <FieldDescription>
            Your resume is attached to every email.
          </FieldDescription>
          <Textarea
            id={`${ids}-body`}
            rows={12}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <FieldError>{errors.body}</FieldError>
        </Field>
      </FieldGroup>
      <PlaceholderList />
      <TemplatePreview
        template={{ subject, body }}
        preview={preview}
        level={previewLevel}
      />
    </form>
  );
}

type EditorProps = {
  /** Null for the user's own template. */
  profileId: string | null;
  /** One per saved language, `en` first. */
  templates: LanguageTemplate[];
  preview: PreviewValues;
};

/** A language code to add as a tab: two letters, lowercased; null when it is not one. */
const parseLanguage = (text: string): string | null => {
  const code = text.trim().toLowerCase();
  return /^[a-z]{2}$/.test(code) ? code : null;
};

/**
 * One tab per language the template exists in, `en` first, and a field to add another. An
 * added language starts as a copy of the English template and exists once it is saved.
 */
function LanguagePicker({
  languages,
  current,
  onSelect,
  onAdd,
  locked,
}: {
  languages: string[];
  current: string;
  onSelect: (language: string) => void;
  onAdd: (language: string) => void;
  /** Unsaved edits: switching language would drop them, so the others are off. */
  locked: boolean;
}) {
  const ids = useId();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  function add(event: React.FormEvent) {
    event.preventDefault();
    const language = parseLanguage(code);
    if (!language) {
      setError('Enter a two-letter language code, such as fr.');
      return;
    }
    setError(null);
    setCode('');
    onAdd(language);
  }

  return (
    <div className="flex flex-col gap-3">
      <Tabs value={current} onValueChange={(v) => onSelect(String(v))}>
        <TabsList aria-label="Template language">
          {languages.map((l) => (
            <TabsTrigger key={l} value={l} disabled={locked && l !== current}>
              {l}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <form onSubmit={add} noValidate className="flex flex-col gap-2">
        <Field invalid={error !== null}>
          <FieldLabel htmlFor={`${ids}-code`}>Language code</FieldLabel>
          <div className="flex gap-2">
            <Input
              id={`${ids}-code`}
              className="w-24"
              maxLength={2}
              disabled={locked}
              value={code}
              onChange={(e) => {
                setCode(e.target.value);
                setError(null);
              }}
            />
            <Button type="submit" variant="outline" disabled={locked}>
              Add language
            </Button>
          </div>
          {locked && (
            <FieldDescription>
              Save your changes before switching language.
            </FieldDescription>
          )}
          <FieldError>{error}</FieldError>
        </Field>
      </form>
    </div>
  );
}

type BodyProps = {
  frame: SectionFormProps;
  profileId: string | null;
  templates: LanguageTemplate[];
  preview: PreviewValues;
};

/** The language tabs and the form; it knows whether the form has unsaved edits. */
function EditorBody({ frame, profileId, templates, preview }: BodyProps) {
  const user = profileId === null;
  const english = templates.find((t) => t.language === BASE_LANGUAGE);
  const [added, setAdded] = useState<string[]>([]);
  const [language, setLanguage] = useState(BASE_LANGUAGE);
  const [dirty, setDirty] = useState(false);
  const { onDirtyChange } = frame;
  const onDirty = useCallback(
    (d: boolean) => {
      setDirty(d);
      onDirtyChange(d);
    },
    [onDirtyChange],
  );
  const saved = templates.map((t) => t.language);
  const languages = [...saved, ...added.filter((l) => !saved.includes(l))];
  const current = templates.find((t) => t.language === language);
  // An added language starts as a copy of the English template.
  const template = current?.template ?? english?.template ?? DEFAULT_TEMPLATE;
  return (
    <div className="flex flex-col gap-6">
      <LanguagePicker
        languages={languages}
        current={language}
        locked={dirty}
        onSelect={setLanguage}
        onAdd={(l) => {
          setAdded((a) => (a.includes(l) ? a : [...a, l]));
          setLanguage(l);
        }}
      />
      <TemplateForm
        key={language}
        {...frame}
        onDirtyChange={onDirty}
        profileId={profileId}
        language={language}
        template={template}
        translated={current?.translated ?? false}
        preview={preview}
        previewLevel={user ? 3 : 4}
      />
    </div>
  );
}

/** The template editor: the user's own under Preferences, or a profile's own on its Email tab. */
export function TemplateEditor({ profileId, templates, preview }: EditorProps) {
  const user = profileId === null;
  return (
    <Section
      title={user ? SECTION_TITLES.emailTemplate : SECTION_TITLES.email}
      lead={
        user
          ? 'The email 10xjobs sends to hiring-post authors, unless a profile has its own.'
          : 'This profile sends its own template.'
      }
      level={user ? 2 : 3}
      formId="email-template-form"
    >
      {(frame) => (
        <EditorBody
          frame={frame}
          profileId={profileId}
          templates={templates}
          preview={preview}
        />
      )}
    </Section>
  );
}

/** Runs a switch, then refreshes the page; a failure toasts and keeps the page as it is. */
function useSwitch(run: () => Promise<SaveResult>) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  async function go() {
    setPending(true);
    let ok = false;
    try {
      ok = (await run()).status === 'saved';
    } catch {
      // Reported below.
    }
    setPending(false);
    if (ok) router.refresh();
    else notifySaveFailed();
  }
  return { pending, go };
}

/**
 * A profile's Email tab: the user's template with a way to give the profile its own, or
 * the profile's own in the editor with a way back to the user's.
 */
export function ProfileTemplate({
  profileId,
  source,
  templates,
  preview,
}: EditorProps & { profileId: string; source: TemplateSource }) {
  const template =
    templates.find((t) => t.language === BASE_LANGUAGE)?.template ??
    DEFAULT_TEMPLATE;
  const own = useSwitch(() => copyTemplateToProfile(profileId));
  const back = useSwitch(() => clearProfileTemplate(profileId));
  const headingId = useId();

  if (source === 'profile') {
    return (
      <div className="flex flex-col gap-6">
        <TemplateEditor
          profileId={profileId}
          templates={templates}
          preview={preview}
        />
        <div>
          <ConfirmDialog
            trigger={
              <Button variant="outline" loading={back.pending}>
                Use my email template instead
              </Button>
            }
            title="Use your email template?"
            description="This profile's own template is deleted, and it sends your email template from now on."
            confirmLabel="Use my template"
            destructive
            onConfirm={back.go}
          />
        </div>
      </div>
    );
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h3 id={headingId} className="text-title-5">
          {SECTION_TITLES.email}
        </h3>
        <p>Uses your email template</p>
        <p className="text-muted-foreground">
          Edit it under{' '}
          <TextLink href={USER_PAGE}>{SECTION_TITLES.emailTemplate}</TextLink>.
        </p>
      </div>
      <TemplatePreview template={template} preview={preview} level={4} />
      <div>
        <Button
          variant="outline"
          loading={own.pending}
          onClick={() => void own.go()}
        >
          Use a different template for this profile
        </Button>
      </div>
    </section>
  );
}
