import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TEMPLATE } from '@xjobs/email';
import { UnsavedChangesProvider } from '@/components/layout/unsaved-changes';
import { ProfileTemplate, TemplateEditor } from './template-editor';

const actions = vi.hoisted(() => ({
  saveTemplate: vi.fn(),
  copyTemplateToProfile: vi.fn(),
  clearProfileTemplate: vi.fn(),
}));
vi.mock('@/app/(app)/preferences/email-template/actions', () => actions);
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const P1 = '3f2b8c1e-6d4a-4b7e-9a1c-2e5f7d9b0a11';
const PREVIEW = {
  role: 'Staff Engineer',
  name: 'Ada Lovelace',
  linkedin: 'https://linkedin.com/in/ada',
};
const T = { subject: 'Application to {role}', body: 'Hi,\n\n{name}' };
const EN = { language: 'en', template: T, translated: false };
const FR = {
  language: 'fr',
  template: { subject: 'Candidature: {role}', body: 'Bonjour,\n\n{name}' },
  translated: true,
};

beforeEach(() => {
  for (const fn of Object.values(actions))
    fn.mockResolvedValue({ status: 'saved' });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderEditor(
  props: Partial<React.ComponentProps<typeof TemplateEditor>> = {},
) {
  return render(
    <UnsavedChangesProvider>
      <TemplateEditor
        profileId={null}
        templates={[EN]}
        preview={PREVIEW}
        {...props}
      />
    </UnsavedChangesProvider>,
  );
}

const subject = () => screen.getByLabelText(/^Subject/) as HTMLInputElement;
const body = () => screen.getByLabelText(/^Body/) as HTMLTextAreaElement;
const preview = () => screen.getByRole('region', { name: 'Preview' });
const save = () => screen.getByRole('button', { name: 'Save changes' });

describe('TemplateEditor', () => {
  it('shows the template and the placeholder meanings', () => {
    renderEditor();
    expect(subject().value).toBe(T.subject);
    expect(body().value).toBe(T.body);
  });

  it('lists five placeholders with their meanings and explains [[ ]]', () => {
    renderEditor();
    for (const p of ['role', 'name', 'linkedin', 'company', 'fit'])
      expect(screen.getByText(`{${p}}`)).toBeTruthy();
    expect(screen.getByText("the role's title from the post")).toBeTruthy();
    expect(screen.getByText('your name')).toBeTruthy();
    expect(screen.getByText('your LinkedIn link')).toBeTruthy();
    expect(
      screen.getByText('The company, when the post names it'),
    ).toBeTruthy();
    expect(
      screen.getByText('One line on why you fit, written per post'),
    ).toBeTruthy();
    expect(screen.getByText('[[ ]]')).toBeTruthy();
  });

  it('the preview fills company and fit with sample values and drops them when absent', () => {
    renderEditor({
      templates: [
        {
          ...EN,
          template: {
            subject: '{role}[[ at {company}]]',
            body: '[[{fit}]]\nBye {name}',
          },
        },
      ],
    });
    expect(within(preview()).getByText('Staff Engineer at Acme')).toBeTruthy();
    expect(preview().textContent).toContain(
      "I've worked with TypeScript and Node.js, both of which your post lists.",
    );
  });

  it('shows the translated mark only on a translated template', () => {
    renderEditor({ templates: [EN, FR] });
    expect(
      screen.queryByText('Translated by Claude, edit to make it yours'),
    ).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'fr' }));
    expect(
      screen.getByText('Translated by Claude, edit to make it yours'),
    ).toBeTruthy();
    expect(subject().value).toBe(FR.template.subject);
  });

  it('saves a template per language', async () => {
    renderEditor({ profileId: P1, templates: [EN, FR] });
    fireEvent.click(screen.getByRole('tab', { name: 'fr' }));
    fireEvent.change(subject(), { target: { value: 'Re: {role}' } });
    fireEvent.click(save());
    await waitFor(() =>
      expect(actions.saveTemplate).toHaveBeenCalledWith(
        P1,
        { subject: 'Re: {role}', body: FR.template.body },
        'fr',
      ),
    );
  });

  it('disables the other languages and Add language while the form has unsaved edits', () => {
    renderEditor({ templates: [EN, FR] });
    const fr = () => screen.getByRole('tab', { name: 'fr' });
    expect(fr().hasAttribute('disabled')).toBe(false);
    fireEvent.change(subject(), { target: { value: 'Changed {role}' } });
    expect(
      fr().hasAttribute('disabled') ||
        fr().getAttribute('aria-disabled') === 'true',
    ).toBe(true);
    expect(
      (
        screen.getByRole('button', {
          name: 'Add language',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      screen.getByText('Save your changes before switching language.'),
    ).toBeTruthy();
  });

  it('a missing name inside [[ ]] shows no marker and no note', () => {
    renderEditor({
      templates: [{ ...EN, template: { subject: 'S', body: 'Hi[[ {name}]]' } }],
      preview: { ...PREVIEW, name: null },
    });
    expect(preview().textContent).not.toContain('[missing');
    expect(preview().textContent).not.toContain("Your name isn't set");
  });

  it('adds a language as a copy of the English template and saves it under that code', async () => {
    renderEditor();
    fireEvent.change(screen.getByLabelText('Language code'), {
      target: { value: 'DE' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add language' }));
    expect(screen.getByRole('tab', { name: 'de' })).toBeTruthy();
    expect(subject().value).toBe(T.subject);
    fireEvent.click(save());
    await waitFor(() =>
      expect(actions.saveTemplate).toHaveBeenCalledWith(null, T, 'de'),
    );
  });

  it('refuses a language code that is not two letters', () => {
    renderEditor();
    fireEvent.change(screen.getByLabelText('Language code'), {
      target: { value: '1x' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add language' }));
    expect(screen.getByText(/two-letter language code/)).toBeTruthy();
    expect(screen.queryByRole('tab', { name: '1x' })).toBeNull();
  });

  it('the preview renders the values and updates as the user types', () => {
    renderEditor();
    expect(
      within(preview()).getByText('Application to Staff Engineer'),
    ).toBeTruthy();
    fireEvent.change(subject(), {
      target: { value: 'Re: {role} for {name}' },
    });
    expect(
      within(preview()).getByText('Re: Staff Engineer for Ada Lovelace'),
    ).toBeTruthy();
    fireEvent.change(body(), { target: { value: 'Find me: {linkedin}' } });
    expect(
      within(preview()).getByText('Find me: https://linkedin.com/in/ada'),
    ).toBeTruthy();
  });

  it('shows the missing-name marker when the name is blank', () => {
    renderEditor({ preview: { ...PREVIEW, name: null } });
    expect(preview().textContent).toContain('[missing: your name]');
    expect(preview().textContent).not.toContain('Ada');
    expect(preview().textContent).toContain("Your name isn't set");
  });

  it('a missing LinkedIn link points to Contacts', () => {
    renderEditor({
      templates: [{ ...EN, template: { subject: 'S', body: '{linkedin}' } }],
      preview: { ...PREVIEW, linkedin: null },
    });
    expect(preview().textContent).toContain('[missing: your LinkedIn link]');
    expect(
      within(preview())
        .getByRole('link', { name: 'Contacts' })
        .getAttribute('href'),
    ).toBe('/preferences/contacts');
  });

  it('saving {city} shows the error under its field and saves nothing', async () => {
    renderEditor();
    fireEvent.change(body(), { target: { value: 'At {city}' } });
    fireEvent.click(save());
    expect(
      await screen.findByText(
        'The body has a brace that is not {role}, {name}, {linkedin}, {company} or {fit}.',
      ),
    ).toBeTruthy();
    expect(body().getAttribute('aria-invalid')).toBe('true');
    expect(subject().getAttribute('aria-invalid')).toBeNull();
    expect(actions.saveTemplate).not.toHaveBeenCalled();
  });

  it('saves the template for its profile and refreshes', async () => {
    renderEditor({ profileId: P1 });
    fireEvent.change(subject(), { target: { value: 'New {role}' } });
    fireEvent.click(save());
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(actions.saveTemplate).toHaveBeenCalledWith(
      P1,
      { subject: 'New {role}', body: T.body },
      'en',
    );
    expect(toast.success).toHaveBeenCalledWith('Saved');
  });

  it("shows the server's field error", async () => {
    actions.saveTemplate.mockResolvedValue({
      status: 'invalid',
      errors: { subject: 'The subject must be one line.' },
    });
    renderEditor();
    fireEvent.click(save());
    expect(
      await screen.findByText('The subject must be one line.'),
    ).toBeTruthy();
  });
});

describe('ProfileTemplate', () => {
  function renderProfile(source: 'default' | 'user' | 'profile') {
    return render(
      <UnsavedChangesProvider>
        <ProfileTemplate
          profileId={P1}
          source={source}
          templates={[
            { language: 'en', template: DEFAULT_TEMPLATE, translated: false },
          ]}
          preview={PREVIEW}
        />
      </UnsavedChangesProvider>,
    );
  }

  it('an inherited template shows the notice and the switch, no editor', async () => {
    renderProfile('user');
    expect(screen.getByText('Uses your email template')).toBeTruthy();
    expect(screen.queryByLabelText(/^Subject/)).toBeNull();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Use a different template for this profile',
      }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(actions.copyTemplateToProfile).toHaveBeenCalledWith(P1);
  });

  it('its own template shows the editor, and switching back deletes it after a confirm', async () => {
    renderProfile('profile');
    expect(screen.queryByText('Uses your email template')).toBeNull();
    expect(screen.getByLabelText(/^Subject/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Use my email template instead' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Use my template' }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(actions.clearProfileTemplate).toHaveBeenCalledWith(P1);
  });

  it('a failed switch toasts and stays', async () => {
    actions.copyTemplateToProfile.mockResolvedValue({ status: 'failed' });
    renderProfile('default');
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Use a different template for this profile',
      }),
    );
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(refresh).not.toHaveBeenCalled();
  });
});
