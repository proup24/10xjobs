# Salary range and currency handling

Date: 2026-12-20. Status: awaiting owner approval.

## Why

A profile can set an optional minimum salary today, and the matcher's `salary` rule rejects jobs paying more than 10% under it. The owner wants:

- **Low-paying jobs removed**, as today.
- **Very high-paying jobs removed in some cases.** It is unusual, but some users need it: people looking for part-time work or less responsibility, or who expect high-paying jobs to require a work authorization they don't hold, and other personal reasons. It is a personal preference, not a quality filter, so it is per profile and off by default.
- **Currencies handled well**: conversion when the job pays in another currency, the accepted-currencies preference kept, and no wrong rejection caused by a misread currency.

On dev (2026-12-20) no profile sets a minimum, so the rule has never decided anything. Over 14 days about 25% of processed jobs state pay (4,514 of 18,322), and almost all listings that carry LinkedIn pay give a range.

## Goals

- A profile holds an optional pay range: a minimum, a maximum, both or neither, in one currency and one period.
- The job's **average pay** decides on both sides: the midpoint of its stated range, or its single figure.
- Rates that are too old are never used, the reason shows the original and the converted pay, and a bare "$" outside the US can't cause a sure rejection.

## Non-goals

- Salary in searches (LinkedIn or Indeed pay filters), in ranking, or in application emails ("salary expectations").
- A pay-based quality filter for everyone (for example, implausible pay as a scam sign).
- Separate counts for "too low" and "too high" in reports: the reason text tells them apart.

## Anti-goals

- Rejecting a job that states no pay, or whose pay can't be converted reliably. Most jobs state none, and missing the right jobs is a failure.
- A wrong sure rejection from a guessed currency.

## Approaches

- **A. Extend the existing `salary` rule (picked).** One rule checks both edges; everything that already says "Salary" (match detail, dismiss and report reasons, review fields, `db:match-shares`) stays as it is. Tradeoff: "too low" and "too high" share one rule in the totals.
- **B. A separate "too high" rule.** Separate totals, but an eleventh listing check (and an extra one for post roles) plumbed through the web app, the analysis scripts and the tests, for a setting most users leave empty.
- **Ruled out: filter by pay before the processor.** Pay is mostly found in the description text (4,514 jobs from text against 2,085 from LinkedIn's field in 14 days), so an early step would miss most of it, and it would reject outside the matcher, which records every decision's reason.

For the bare "$" fix, the owner chose to fix it. How it is fixed is a design call (below): in code from the stored quote, not by changing the processor prompt, so no Claude calls, prompt eval or `db:reprocess` are needed.

## Design

### Profile

- New nullable `profiles.salaryMax Int`, next to `salaryMin`, in the Prisma contract (`libs/database/src/contract/contract.prisma`).
- Replace `profiles_salary_all_or_none` with: currency and period are set exactly when at least one of `salaryMin` and `salaryMax` is set. Keep `salaryMin > 0` and add `salaryMax > 0`, plus `salaryMax >= salaryMin` when both are set.
- Existing rows are unaffected (no profile on dev has a minimum).
- Migration rules from memory: advance the `app/refs/db.json` hash and regenerate `database.types.ts`.

### Form (Profile → Location and terms, and setup step 4)

- The collapsed "Add a minimum salary" becomes "Add a salary range". When open: a minimum amount, a maximum amount (both optional, at least one required), one currency, one period.
- Hint under the maximum: jobs paying well above it are left out; leave it empty for no limit.
- Validation: at least one amount; each a positive whole number; maximum ≥ minimum; currency and period required.
- The setup review line reads "Salary range" with "at least X", "at most Y", "X–Y" or "No range".
- "Accepted currencies" stays as it is.
- Built only from `components/ui` and theme tokens (`apps/web/DESIGN.md`).

### Where job pay comes from (unchanged)

`combineSalary` already picks one salary per job: the description's when the posting text states pay; otherwise LinkedIn's (or Indeed's) structured pay field, kept only when employer-provided with a known period, and marked `sure`. When both exist and disagree, the description wins and a conflict is recorded. On dev, all 2,085 listings with LinkedIn pay in 14 days were employer-provided with a period, so none were dropped. This design keeps that order.

### Matcher `salary` rule (`apps/xjobs/src/modules/matcher/rules/salary.ts`)

1. The profile sets neither amount: `pass`, "you set no salary range" (as today).
2. The job states no salary, no amount, an amount ≤ 0, no currency, or pay that can't be converted: `unknown` (as today).
3. Job pay = `(min + max) / 2` when both are stated, else whichever is stated. Converted to the profile's currency and period with `convertPay`.
4. Minimum set and converted < `min × (1 − SALARY_MARGIN)`: `fail`, "job pays about X on average, more than 10% below your minimum …".
5. Maximum set and converted > `max × (1 + SALARY_MARGIN)`: `fail`, "… more than 10% above your maximum …".
6. Within the margin just outside either edge (90–100% of the minimum, 100–110% of the maximum): `unknown`. Anything inside the range passes. *(Builder-check call: the same pattern as today's minimum.)*
7. Fails rest on the salary fact's confidence as today: on an unsure salary a fail sends the job to review, not to rejected.
8. When the job's currency or period differs from the profile's, the reason shows both: "job pays about 230,000 EUR per year (250,000 USD per year on average) …". `detail` keeps `converted` and adds `average` (in the job's own currency and period).
9. `profileValue` becomes `{ min, max, currency, period }`. The web app doesn't show `profileValue` today, and this change doesn't add it: the reason text names the range. *(Builder-check call.)*

`SALARY_MARGIN` stays 0.1. Bump `MATCHER_VERSION`.

### Stale rates

- `RatesRepository.all()` returns only rates fetched within the last 7 days (`exchange_rates."fetchedAt"`). A currency with only an older rate has no rate, so conversion gives `unknown`, never a comparison with outdated numbers.
- The match worker logs a warning when rates are past the limit, so a broken refresh is visible.
- 7 days is a constant next to `RATES_SOURCE_URL`.

### Bare "$" in description text

The processor returns an ISO code for every salary, with no rule for "$", so "$120k" in a Canadian or Australian posting is read as USD.

In facts building (`combineSalary` in `apps/xjobs/src/modules/facts/rules/combine.ts`), a **description** salary becomes `confidence: 'unsure'` when:

- the processor read the currency as `USD` (the default guess the problem is about; a CAD reading taken from context is left alone),
- its quote contains `$` with no currency marker in the quote: an ISO code (`USD`, `CAD`, `AUD`, …) or a prefixed symbol (`US$`, `C$`, `CA$`, `A$`, `AU$`, `NZ$`, `S$`, `HK$`, `MX$`, …), and
- the job's openings name at least one place and none of them is in the US. A job that names no place keeps `sure`: most such "$" jobs are US, and marking them unsure would make salary reviews common.

*(Builder-check calls: the USD condition and the no-place case keep salary reviews rare.)*

LinkedIn's own pay field is untouched (structured, employer-provided, with an explicit currency). On dev, every description salary has a quote; 2,404 of 3,227 quotes with "$" in 14 days carry no marker, most of them US jobs, which keep `sure`.

An unsure salary also makes the `currency` rule's outcome rest on it (as today), so a currency fail on such a job goes to review too.

Bump `FACTS_VERSION` (15 → 16). The match sweep already rebuilds facts with an older version (`STALE_FACTS` in `matcher.repository.ts`), so no command is needed.

### Rollout (dev)

1. Merge and deploy: the migration applies, the match worker restarts.
2. Facts rebuild by themselves in the match sweep after the `FACTS_VERSION` bump; watch that it catches up.
3. `db:rematch -- --all` after the `MATCHER_VERSION` bump.
4. Checks: set a range on a test profile and confirm one job each that passes, fails low, fails high and goes `unknown` within the margin; one bare-"$" non-US job that goes to review rather than rejected; `db:match-shares` shows salary reviews staying rare.

## Left to the builder

- Exact copy for the form, hints and reasons, within the meaning above.
- The full list of currency markers in the "$" check, and its tests.
- How the US place test reads openings (country code `US` or a place inside it, through the place index).
- PR split. Suggested: (1) migration, matcher, rates and web form; (2) the "$" facts change. Each is independent; open the second only after the first merges (no stacked PRs).
