import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AboutAnswers,
  EligibilityAnswers,
  JobAnswers,
  TermsAnswers,
} from '@/lib/setup/answers';
import type { ValueLists } from '@/lib/setup/value-lists';
import { Review } from './review';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
const publishProfileAction = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/preferences/publish-action', () => ({
  publishProfileAction,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const CITY = '8f9c1a52-3b1e-4c7a-9d2e-1f0a2b3c4d5e';

const lists: ValueLists = {
  positions: [{ value: 'backend_engineer', label: 'Backend Engineer' }],
  seniorities: [{ value: 'senior', label: 'Senior' }],
  contractTypes: [{ value: 'full_time', label: 'Full Time' }],
  engagements: [{ value: 'employee', label: 'Employee' }],
  techs: [
    { value: 'typescript', label: 'TypeScript', searchable: true },
    { value: 'postgresql', label: 'PostgreSQL', searchable: true },
  ],
  languages: [{ value: 'en', label: 'English' }],
  currencies: [{ value: 'EUR', label: 'Euro' }],
  countries: [
    { value: 'FR', label: 'France' },
    { value: 'DE', label: 'Germany' },
  ],
  regions: [{ value: 'EU', label: 'European Union' }],
  cities: [{ value: CITY, label: 'Berlin, Germany' }],
};

const about: AboutAnswers = {
  name: 'Ada Lovelace',
  phone: '+33 1 23',
  linkedin: 'https://linkedin.com/in/ada',
  links: [{ kind: 'github', value: 'https://github.com/ada' }],
};

const eligibility: EligibilityAnswers = {
  residenceCountry: 'FR',
  acceptsSponsorship: true,
  authorizations: [
    { kind: 'citizenship', place: 'FR' },
    { kind: 'work-permit', place: 'EU' },
  ],
  noneConfirmed: false,
};

const job: JobAnswers = {
  position: 'backend_engineer',
  yearsOfExperience: 7,
  seniorities: ['senior'],
  techs: [
    { code: 'typescript', main: true },
    { code: 'postgresql', main: false },
  ],
  languages: [{ lang: 'en', level: 'fluent' }],
  acceptsOtherPostingLanguages: false,
};

const terms: TermsAnswers = {
  places: [
    {
      place: { kind: 'region', code: 'EU' },
      hybrid: true,
      onsite: false,
    },
    {
      place: { kind: 'city', id: CITY },
      hybrid: true,
      onsite: true,
    },
  ],
  remoteAlsoOk: [],
  timezoneCurrent: 60,
  timezoneMin: -120,
  timezoneMax: 330,
  contractTypes: ['full_time'],
  engagements: ['employee'],
  noticePeriodDays: 30,
  salary: { min: 80_000, max: null, currency: 'EUR', period: 'year' },
  acceptsAnyCurrency: false,
  acceptedCurrencies: ['EUR'],
};

function setup(termsOverride: Partial<typeof terms> = {}) {
  return render(
    <Review
      profileId="p1"
      about={about}
      eligibility={eligibility}
      job={job}
      terms={{ ...terms, ...termsOverride }}
      resume={{ filename: 'cv.pdf', sizeBytes: 123_456 }}
      lists={lists}
    />,
  );
}

const card = (title: string) =>
  screen
    .getByRole('heading', { level: 2, name: title })
    .closest('[data-slot="card"]') as HTMLElement;

describe('Review', () => {
  it('says remote only when there are no hybrid or on-site places', () => {
    setup({ places: [] });
    const row = within(card('Location and terms')).getByText("Where you'd work")
      .parentElement as HTMLElement;
    expect(within(row).getByText('Remote only')).toBeTruthy();
  });

  it('one card per step with an Edit link to its path', () => {
    setup();
    const steps = [
      ['About you', '/setup/about'],
      ['Where you can work', '/setup/eligibility'],
      ['The job you want', '/setup/job'],
      ['Location and terms', '/setup/terms'],
      ['Resume', '/setup/resume'],
    ] as const;
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(
      steps.length,
    );
    for (const [title, path] of steps) {
      const link = within(card(title)).getByRole('link', {
        name: `Edit ${title}`,
      });
      expect(link.getAttribute('href')).toBe(path);
    }
  });

  it('Finish publishes and goes to the matches view', async () => {
    publishProfileAction.mockResolvedValue({
      status: 'published',
      href: '/?profile=p1',
    });
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/?profile=p1'));
    expect(publishProfileAction).toHaveBeenCalledWith('p1');
  });

  it('a failed publish shows the message and Finish works again', async () => {
    publishProfileAction.mockResolvedValue({
      status: 'failed',
      message: 'Try again.',
    });
    setup();
    const finish = () =>
      screen.getByRole('button', { name: 'Finish' }) as HTMLButtonElement;
    fireEvent.click(finish());
    expect((await screen.findByRole('alert')).textContent).toBe('Try again.');
    expect(push).not.toHaveBeenCalled();
    await waitFor(() => expect(finish().disabled).toBe(false));
  });

  it('a rejected publish request shows the failure message and Finish works again', async () => {
    publishProfileAction.mockRejectedValue(new Error('network'));
    setup();
    const finish = () =>
      screen.getByRole('button', { name: 'Finish' }) as HTMLButtonElement;
    fireEvent.click(finish());
    expect((await screen.findByRole('alert')).textContent).toBe(
      "Couldn't publish the profile. It's saved; try Finish again.",
    );
    expect(push).not.toHaveBeenCalled();
    await waitFor(() => expect(finish().disabled).toBe(false));
  });

  it('shows labels, never codes', () => {
    setup();
    const a = within(card('About you'));
    expect(a.getByText('Ada Lovelace')).toBeTruthy();
    expect(a.getByText('GitHub: https://github.com/ada')).toBeTruthy();

    const e = within(card('Where you can work'));
    expect(e.getByText('France')).toBeTruthy();
    expect(e.getByText('Yes')).toBeTruthy();
    expect(e.getByText('Citizenship: France')).toBeTruthy();
    expect(e.getByText('Work permit: European Union')).toBeTruthy();

    const j = within(card('The job you want'));
    expect(j.getByText('Backend Engineer')).toBeTruthy();
    expect(j.getByText('7 years')).toBeTruthy();
    expect(j.getByText('Senior')).toBeTruthy();
    expect(j.getByText('TypeScript (main)')).toBeTruthy();
    expect(j.queryByText(/searched/)).toBeNull();
    expect(j.getByText('PostgreSQL')).toBeTruthy();
    expect(j.getByText('English: Fluent')).toBeTruthy();

    const t = within(card('Location and terms'));
    expect(t.getByText('European Union: Hybrid')).toBeTruthy();
    expect(t.getByText('Berlin, Germany: Hybrid, On-site')).toBeTruthy();
    expect(t.getByText('UTC+1, working with UTC−2 to UTC+5:30')).toBeTruthy();
    expect(t.getByText('Full Time')).toBeTruthy();
    expect(t.getByText('Employee')).toBeTruthy();
    expect(t.getByText('1 month')).toBeTruthy();
    expect(t.getByText('At least €80,000 per year')).toBeTruthy();
    expect(t.getByText('Euro')).toBeTruthy();

    const r = within(card('Resume'));
    expect(r.getByText('cv.pdf, 121 KB')).toBeTruthy();

    for (const code of ['backend_engineer', 'full_time', 'FR', CITY]) {
      expect(screen.queryByText(new RegExp(code))).toBeNull();
    }
  });

  it.each([
    [{ min: 100_000, max: null }, 'At least €100,000 per year'],
    [{ min: null, max: 150_000 }, 'At most €150,000 per year'],
    [{ min: 100_000, max: 150_000 }, '€100,000–€150,000 per year'],
  ])('shows the salary range %j', (amounts, text) => {
    setup({ salary: { ...amounts, currency: 'EUR', period: 'year' } });
    const t = within(card('Location and terms'));
    expect(t.getByText('Salary range')).toBeTruthy();
    expect(t.getByText(text)).toBeTruthy();
  });

  it('lists posts in other languages', () => {
    setup();
    const row = (c: HTMLElement) =>
      within(c).getByText('Posts in other languages').nextElementSibling;
    expect(row(card('The job you want'))?.textContent).toBe('Not accepted');
    cleanup();
    render(
      <Review
        profileId="p1"
        about={about}
        eligibility={eligibility}
        job={{ ...job, acceptsOtherPostingLanguages: true }}
        terms={terms}
        resume={{ filename: 'cv.pdf', sizeBytes: 123_456 }}
        lists={lists}
      />,
    );
    expect(row(card('The job you want'))?.textContent).toBe('Accepted');
  });

  it('an unknown code shows "Unknown", never the code', () => {
    render(
      <Review
        profileId="p1"
        about={about}
        eligibility={{ ...eligibility, residenceCountry: 'ZZ' }}
        job={{ ...job, position: 'mystery_engineer' }}
        terms={{ ...terms, noticePeriodDays: 45 }}
        resume={{ filename: 'cv.pdf', sizeBytes: 10 }}
        lists={lists}
      />,
    );
    expect(
      within(card('Where you can work')).getByText('Unknown'),
    ).toBeTruthy();
    expect(within(card('The job you want')).getByText('Unknown')).toBeTruthy();
    expect(
      within(card('Location and terms')).getByText('Unknown'),
    ).toBeTruthy();
    for (const raw of [/ZZ/, /mystery_engineer/, /45/]) {
      expect(screen.queryByText(raw)).toBeNull();
    }
  });

  it('shows the empty answers plainly', () => {
    render(
      <Review
        profileId="p1"
        about={{ name: 'Ada', phone: null, linkedin: null, links: [] }}
        eligibility={{
          ...eligibility,
          acceptsSponsorship: false,
          authorizations: [],
          noneConfirmed: true,
        }}
        job={job}
        terms={{
          ...terms,
          salary: null,
          acceptsAnyCurrency: true,
          acceptedCurrencies: [],
        }}
        resume={{ filename: 'cv.pdf', sizeBytes: 10 }}
        lists={lists}
      />,
    );
    expect(within(card('Where you can work')).getByText('No')).toBeTruthy();
    expect(
      within(card('Where you can work')).getByText(
        "I don't hold any work authorization",
      ),
    ).toBeTruthy();
    const t = within(card('Location and terms'));
    expect(t.getByText('No range')).toBeTruthy();
    expect(t.getByText('Any currency')).toBeTruthy();
    expect(within(card('About you')).queryByText('Phone')).toBeNull();
  });
});
