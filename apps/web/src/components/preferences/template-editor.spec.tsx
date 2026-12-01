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
        template={T}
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
    expect(screen.getByText("the role's title from the post")).toBeTruthy();
    expect(screen.getByText('your name')).toBeTruthy();
    expect(screen.getByText('your LinkedIn link')).toBeTruthy();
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
      template: { subject: 'S', body: '{linkedin}' },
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
    expect(actions.saveTemplate).toHaveBeenCalledWith(P1, {
      subject: 'New {role}',
      body: T.body,
    });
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
          template={DEFAULT_TEMPLATE}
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
