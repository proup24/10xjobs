import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { JobPosting } from '@/lib/matches/postings';
import { groupByJob } from '@/lib/matches/group';
import { JobPostings, MergedBadge } from './job-postings';
import { MatchRowLink } from './match-row';
import { matchRow } from './test-fixtures';

const now = new Date('2026-11-17T12:00:00Z');

const posting = (over: Partial<JobPosting>): JobPosting => ({
  rawItemId: 'r',
  channel: 'LINKEDIN_JOB_BOARD',
  title: 'Engineer',
  location: 'Berlin',
  postedAt: '2026-11-17T09:00:00Z',
  postingUrl: 'https://www.linkedin.com/jobs/view/1',
  shown: false,
  titleDiffers: false,
  placeDiffers: false,
  descriptionDiffers: false,
  applyUrl: null,
  closed: false,
  fits: false,
  ...over,
});

const two = [
  posting({
    rawItemId: 'a',
    title: 'Backend Engineer',
    shown: true,
    postingUrl: 'https://www.linkedin.com/jobs/view/1',
  }),
  posting({
    rawItemId: 'b',
    title: 'Backend Developer',
    titleDiffers: true,
    postingUrl: 'https://www.linkedin.com/jobs/view/2',
  }),
];

afterEach(cleanup);

describe('posting link wording', () => {
  it('names the posting source', () => {
    render(
      <JobPostings
        postings={[
          two[0],
          posting({
            rawItemId: 'i',
            channel: 'INDEED',
            postingUrl: 'https://www.indeed.com/viewjob?jk=1',
          }),
          posting({
            rawItemId: 'x',
            channel: 'SOMETHING_ELSE',
            postingUrl: 'https://example.com/jobs/1',
          }),
        ]}
        now={now}
      />,
    );
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByText('View on Indeed')).toBeTruthy();
    expect(screen.getByText('View on LinkedIn')).toBeTruthy();
    expect(screen.getByText('View posting')).toBeTruthy();
  });
});

describe('actor badge', () => {
  it('names the actor on a cheap posting', () => {
    render(
      <JobPostings
        postings={[
          two[0],
          posting({
            rawItemId: 'c',
            channel: 'LINKEDIN_JOB_BOARD_CHEAP',
            postingUrl: 'https://www.linkedin.com/jobs/view/3',
          }),
        ]}
        now={now}
      />,
    );
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByText('LinkedIn · cheap_scraper')).toBeTruthy();
  });
});

describe('one LinkedIn job seen by both actors', () => {
  const harvest = posting({
    rawItemId: 'h',
    channel: 'LINKEDIN_JOB_BOARD',
    title: 'Backend Engineer',
    location: 'Berlin, Germany',
    shown: true,
    postingUrl: 'https://www.linkedin.com/jobs/view/1',
  });
  // The trial's copy of the same LinkedIn job: its text and place differ.
  const cheap = posting({
    rawItemId: 'c',
    channel: 'LINKEDIN_JOB_BOARD_CHEAP',
    title: 'Backend Engineer (trial copy)',
    location: 'Berlin',
    placeDiffers: true,
    descriptionDiffers: true,
    titleDiffers: true,
    postingUrl: 'https://www.linkedin.com/jobs/view/1',
  });
  const other = posting({
    rawItemId: 'o',
    channel: 'LINKEDIN_JOB_BOARD',
    title: 'Backend Developer',
    titleDiffers: true,
    postingUrl: 'https://www.linkedin.com/jobs/view/2',
  });

  it('is one posting, not a merge', () => {
    const { container } = render(
      <>
        <MergedBadge postings={[cheap, harvest]} />
        <JobPostings postings={[cheap, harvest]} now={now} />
      </>,
    );
    expect(container.innerHTML).toBe('');
  });

  it('counts it once among other postings', () => {
    render(<MergedBadge postings={[harvest, cheap, other]} />);
    expect(screen.getByText('Merged · 2 postings')).toBeTruthy();
  });

  it("shows one row with harvestapi's fields and a badge per actor, harvestapi first", () => {
    render(<JobPostings postings={[cheap, harvest, other]} now={now} />);
    fireEvent.click(
      screen.getByRole('button', { name: '2 postings share this apply link' }),
    );
    const [first, second] = screen.getAllByRole('listitem');
    expect(first.textContent).toContain('Backend Engineer');
    expect(first.textContent).not.toContain('trial copy');
    expect(first.textContent).toContain('Berlin, Germany');
    expect(first.textContent).toContain('shown above');
    expect(first.textContent).not.toContain('differs');
    const text = first.textContent ?? '';
    expect(text.indexOf('LinkedIn · harvestapi')).toBeGreaterThan(-1);
    expect(text.indexOf('LinkedIn · cheap_scraper')).toBeGreaterThan(
      text.indexOf('LinkedIn · harvestapi'),
    );
    expect(second.textContent).toContain('Backend Developer');
  });
});

describe('merged postings', () => {
  it('shows nothing for one posting', () => {
    const { container } = render(
      <>
        <JobPostings postings={[two[0]]} now={now} />
        <MergedBadge postings={[two[0]]} />
      </>,
    );
    expect(container.innerHTML).toBe('');
  });

  it('shows the badge with the count', () => {
    render(<MergedBadge postings={two} />);
    expect(screen.getByText('Merged · 2 postings')).toBeTruthy();
  });

  it('starts collapsed', () => {
    render(<JobPostings postings={two} now={now} />);
    const toggle = screen.getByRole('button', {
      name: '2 postings share this apply link',
    });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Backend Engineer')).toBeNull();
    expect(screen.queryByText('Backend Developer')).toBeNull();
  });

  it('lists each posting when opened', () => {
    render(<JobPostings postings={two} now={now} />);
    const toggle = screen.getByRole('button', {
      name: '2 postings share this apply link',
    });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const [first, second] = screen.getAllByRole('listitem');
    expect(first.textContent).toContain('Backend Engineer');
    expect(first.textContent).toContain('shown above');
    expect(first.textContent).not.toContain('title differs');
    expect(second.textContent).toContain('Backend Developer');
    expect(second.textContent).toContain('title differs');
    expect(second.textContent).not.toContain('place differs');
    expect(second.textContent).not.toContain('description differs');
    const links = screen.getAllByRole('link', { name: 'View on LinkedIn' });
    expect(links.map((l) => l.getAttribute('href'))).toEqual([
      'https://www.linkedin.com/jobs/view/1',
      'https://www.linkedin.com/jobs/view/2',
    ]);
    for (const l of links) {
      expect(l.getAttribute('target')).toBe('_blank');
      expect(l.getAttribute('rel')).toBe('noopener noreferrer');
    }
  });

  it('omits the LinkedIn link for a posting without one', () => {
    render(
      <JobPostings
        postings={[two[0], posting({ rawItemId: 'c', postingUrl: null })]}
        now={now}
      />,
    );
    fireEvent.click(screen.getByRole('button'));
    expect(
      screen.getAllByRole('link', { name: 'View on LinkedIn' }),
    ).toHaveLength(1);
  });
});

describe('each place with its own apply link', () => {
  it("links each posting's apply link and its own posting link, the posting link alone without one", () => {
    render(
      <JobPostings
        postings={[
          posting({
            rawItemId: 'a',
            shown: true,
            applyUrl: 'https://jobs.example.com/apply/us',
            postingUrl: 'https://www.linkedin.com/jobs/view/1',
          }),
          posting({
            rawItemId: 'b',
            location: 'Canada',
            placeDiffers: true,
            applyUrl: null,
            postingUrl: 'https://www.linkedin.com/jobs/view/2',
          }),
        ]}
        now={now}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: '2 postings of this job' }),
    );
    const [first, second] = screen.getAllByRole('listitem');
    const [apply, own] = within(first).getAllByRole('link');
    expect(apply.textContent).toBe('Apply');
    expect(apply.getAttribute('href')).toBe(
      'https://jobs.example.com/apply/us',
    );
    expect(apply.getAttribute('target')).toBe('_blank');
    expect(apply.getAttribute('rel')).toBe('noopener noreferrer');
    expect(own.textContent).toBe('View on LinkedIn');
    expect(own.getAttribute('href')).toBe(
      'https://www.linkedin.com/jobs/view/1',
    );
    const links = within(second).getAllByRole('link');
    expect(links.map((l) => l.textContent)).toEqual(['View on LinkedIn']);
    expect(links[0].getAttribute('href')).toBe(
      'https://www.linkedin.com/jobs/view/2',
    );
  });

  it('shows one link when the apply link is the posting link', () => {
    const url = 'https://boards.greenhouse.io/acme/jobs/1';
    render(
      <JobPostings
        postings={[
          posting({ rawItemId: 'a', shown: true }),
          posting({
            rawItemId: 'b',
            channel: 'GREENHOUSE',
            applyUrl: url,
            postingUrl: url,
          }),
        ]}
        now={now}
      />,
    );
    fireEvent.click(screen.getByRole('button'));
    const [, second] = screen.getAllByRole('listitem');
    expect(
      within(second)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['Apply']);
  });

  it('follows only an http(s) apply link, else the posting link', () => {
    render(
      <JobPostings
        postings={[
          posting({ rawItemId: 'a', shown: true }),
          posting({
            rawItemId: 'b',
            applyUrl: 'javascript:alert(1)',
            postingUrl: 'https://www.linkedin.com/jobs/view/2',
          }),
        ]}
        now={now}
      />,
    );
    fireEvent.click(screen.getByRole('button'));
    const [, second] = screen.getAllByRole('listitem');
    const links = within(second).getAllByRole('link');
    expect(links.map((l) => l.textContent)).toEqual(['View on LinkedIn']);
  });

  it('reads "share this apply link" for one place, "of this job" for several', () => {
    const one = [
      posting({ rawItemId: 'a', shown: true }),
      posting({
        rawItemId: 'b',
        postingUrl: 'https://www.linkedin.com/jobs/view/2',
      }),
    ];
    render(<JobPostings postings={one} now={now} />);
    expect(
      screen.getByRole('button', { name: '2 postings share this apply link' }),
    ).toBeTruthy();
    cleanup();
    render(
      <JobPostings
        postings={[
          one[0],
          { ...one[1], placeDiffers: true, location: 'Canada' },
        ]}
        now={now}
      />,
    );
    expect(
      screen.getByRole('button', { name: '2 postings of this job' }),
    ).toBeTruthy();
  });

  it('names each Apply link by its place', () => {
    render(
      <JobPostings
        postings={[
          posting({
            rawItemId: 'a',
            shown: true,
            location: null,
            applyUrl: 'https://a/1',
          }),
          posting({
            rawItemId: 'b',
            location: 'Canada',
            applyUrl: 'https://a/2',
            postingUrl: 'https://www.linkedin.com/jobs/view/2',
          }),
        ]}
        now={now}
      />,
    );
    fireEvent.click(screen.getByRole('button'));
    expect(
      screen.getByRole('link', { name: 'Apply' }).getAttribute('href'),
    ).toBe('https://a/1');
    expect(
      screen.getByRole('link', { name: 'Apply (Canada)' }).getAttribute('href'),
    ).toBe('https://a/2');
  });

  it('marks a LinkedIn job closed only when every actor copy is', () => {
    const url = 'https://www.linkedin.com/jobs/view/7';
    const harvest = posting({ rawItemId: 'h', postingUrl: url, closed: true });
    const cheap = posting({
      rawItemId: 'c',
      channel: 'LINKEDIN_JOB_BOARD_CHEAP',
      postingUrl: url,
      closed: false,
    });
    const other = posting({ rawItemId: 'a', shown: true });
    render(<JobPostings postings={[other, harvest, cheap]} now={now} />);
    fireEvent.click(screen.getByRole('button'));
    expect(screen.queryByText('Closed')).toBeNull();
    cleanup();
    render(
      <JobPostings
        postings={[other, harvest, { ...cheap, closed: true }]}
        now={now}
      />,
    );
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByText('Closed')).toBeTruthy();
  });

  it('marks a closed posting', () => {
    render(
      <JobPostings
        postings={[
          posting({ rawItemId: 'a', shown: true }),
          posting({
            rawItemId: 'b',
            closed: true,
            postingUrl: 'https://www.linkedin.com/jobs/view/2',
          }),
        ]}
        now={now}
      />,
    );
    fireEvent.click(screen.getByRole('button'));
    const [first, second] = screen.getAllByRole('listitem');
    expect(within(first).queryByText('Closed')).toBeNull();
    expect(within(second).getByText('Closed')).toBeTruthy();
  });

  it('keeps the place differs mark and the merged badge', () => {
    const list = [
      posting({ rawItemId: 'a', shown: true, fits: true }),
      posting({
        rawItemId: 'b',
        location: 'Canada',
        placeDiffers: true,
        applyUrl: 'https://jobs.example.com/apply/ca',
        postingUrl: 'https://www.linkedin.com/jobs/view/2',
      }),
    ];
    render(
      <>
        <MergedBadge postings={list} />
        <JobPostings postings={list} now={now} />
      </>,
    );
    expect(screen.getByText('Merged · 2 postings')).toBeTruthy();
    fireEvent.click(screen.getByRole('button'));
    const [, second] = screen.getAllByRole('listitem');
    expect(second.textContent).toContain('place differs');
    expect(
      within(second).getByRole('link', { name: 'Apply (Canada)' }),
    ).toBeTruthy();
  });
});

describe('the card and the postings toggle count places alike', () => {
  const entry = (
    rawItemId: string,
    channel: string,
    location: string,
    codes: { countryCode: string; city: string } | null,
  ) => ({
    rawItemId,
    channel,
    location,
    ...codes,
    postingUrl: `https://example.com/${rawItemId}`,
    applyUrl: null,
    closed: false,
    postedAt: '2026-11-17T09:00:00Z',
    firstSeenAt: '2026-11-17T09:00:00Z',
  });
  // Greenhouse gives only the location text; harvestapi codes the place.
  const gh = entry('gh', 'GREENHOUSE', 'Paris, France', null);
  // The same place worded differently: the database marks it "place differs".
  const li = entry('li', 'LINKEDIN_JOB_BOARD', 'Paris, Île-de-France, France', {
    countryCode: 'FR',
    city: 'Paris',
  });
  const lyon = entry('ly', 'LINKEDIN_JOB_BOARD', 'Lyon, France', {
    countryCode: 'FR',
    city: 'Lyon',
  });
  const postingOf = (e: ReturnType<typeof entry>, shown: boolean) =>
    posting({
      rawItemId: e.rawItemId,
      channel: e.channel,
      location: e.location,
      postingUrl: e.postingUrl,
      shown,
      placeDiffers: !shown,
    });

  const renderBoth = (places: ReturnType<typeof entry>[]) => {
    const [job] = groupByJob([
      matchRow({ location: 'Paris, France', places, fitSources: null }),
    ]);
    render(
      <>
        <MatchRowLink
          job={job}
          href="/?job=J"
          selected={false}
          now={now}
          showProfiles={false}
          profileLabels={{}}
        />
        <JobPostings
          postings={places.map((e, i) => postingOf(e, i === 0))}
          places={job.rows[0].places}
          now={now}
        />
      </>,
    );
  };

  it('one place: no "+N" on the card, "share this apply link" in the toggle', () => {
    renderBoth([gh, li]);
    expect(screen.getByText('Acme · Paris, France · Remote')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '2 postings share this apply link' }),
    ).toBeTruthy();
  });

  it('Paris and Lyon: "+1 place" on the card, "of this job" in the toggle', () => {
    renderBoth([gh, li, lyon]);
    expect(
      screen.getByText('Acme · Paris, France +1 place · Remote'),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '3 postings of this job' }),
    ).toBeTruthy();
  });
});
