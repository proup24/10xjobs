# One place rule follow-ups: arrangement in code, four wording gaps, one role-kind rule

Date: 2026-12-20. Status: approved by the owner 2026-12-20. Follows `2026-12-19-remote-place-rule-design.md` (PR #267, live on dev, key `72f4479358ddf147`). Decisions marked _(owner)_ are the owner's from the 2026-12-20 session; _(my call)_ marks calls made while writing.

## Why

PR #267 left four follow-ups (memory note `one-place-rule-build`, PR #267 body):

1. Eight arrangement misses on its new golden cases.
2. Four parked prompt wording gaps in `prompts/system.prompt.ts`.
3. Role kind read by two different rules: listings from the duties ("never from the title"), posts from the title's kind word, and four post-only rules (tech lead, AI/ML, manual QA, product consultant) that listings never get. #267's spec, decision 10, deferred it here.
4. An optional listing eval on `main` to measure the mainStack spread.

Every prompt edit changes the post prompt hash, which turns automatic sending off until a passing post eval prints a new `EMAIL_SENDING_KEY`. So all prompt work ships as **one change, one post eval, one key** _(owner)_.

Anti-goals this serves: applying to the wrong jobs (a role kind or a time zone misread qualifies the wrong job), and missing the right ones (a role kind misread rejects it, or a required time zone dropped makes a mismatch pass).

## Decided by the owner

Do not reopen these.

1. **The top-level `arrangement` is computed in code from the openings, not written by Claude.** The prompt already defines it as a pure summary of the openings: the least flexible of their arrangements, `onsite` before `hybrid` before `remote`. In five of the eight misses (listings Heritage `01a27a0d…`, Madeira `01a212cd…`, Evolve `01a284c1…`, Leidos `01a284f4…`; post #170 "Hybrid/In-office") Claude read the openings right and broke only the summary rule. No label changes for these five.
2. **Role kind: one shared rule, duties when the posting gives them, otherwise the title's kind word.** The four post-only rules move into the shared rules, so listings get them too.
3. **No listing eval on `main`.** This change's listing run is judged on mainStack against **0.889** (#267 run 2), not #266's 0.925.
4. **Only the post eval gates** (carried from #267). The listing eval informs and never blocks a merge.

## Approaches considered

For the arrangement misses:

- **A. Compute the top-level `arrangement` in code (chosen).** It removes the misses for good, needs no eval of its own, and the field can no longer contradict the openings. The one thing lost is the consistency check that marks a job unsure when the summary disagrees with its openings. That check fires only on this same slip.
- **B. Relabel the five cases to what Claude reads.** Free, but the labels would then break the prompt's own order rule.
- **C. Reword the prompt rule.** The rule is already plain and Claude ignores it, so a reword may not hold, and each retry is a paid eval.
- (Leaving them as known misses costs nothing in matching, since no match decision reads the field. But they show as the wrong word on the match page and keep the listing `arrangement` score under its bar.)

For role kind:

- **1. Duties when given, otherwise the title (chosen).** Each kind of posting keeps roughly today's reading, now written once. Listings gain the four rules.
- 2. The title decides everywhere. Simplest, but a listing whose title names a different job than its duties goes by the title: the failure the listing rule exists to stop.
- 3. The duties decide everywhere. Posts rarely give duties, so Claude would guess from a skills line, and today's "AI Engineering Backend Senior" ruling breaks.

The rest has one sensible way: one PR, the code change riding with the prompt change.

## Design

### 1. Top-level `arrangement` in code (decision 1)

- **Model output:** drop `arrangement` from the model output schema (`schema/model-output.ts`) for listings and for post roles, and drop its rule from the prompt: the top-level bullet under "### arrangements" ("The top-level `arrangement` is the overall arrangement …") and `arrangement` from the "Field paths" key list. Claude is no longer asked for it.
- **Computed:** a pure function fills the stored document's `arrangement` fact from the openings, in `FactAssembler.assemble` (which builds both listing and post documents), **after `checkQuotes` and before `checkConsistency`** _(my call)_: computed before `checkQuotes`, a remote opening with an empty quote would give a sure fact with an empty quote, which `checkFactQuotes` marks unsure and sends to review:
  - `value`: the least flexible arrangement any opening offers, `onsite` before `hybrid` before `remote`; `unstated` when every opening is `["unstated"]`.
  - `quote`: the quote of an opening that offers that arrangement (the first such); `""` for `unstated`.
  - `confidence`: that opening's confidence; `sure` for `unstated` _(my call)_.
  - Provenance: `decidedBySchema` allows only `'generator'`, so the computed fact keeps `decidedBy: 'generator'` _(my call)_; no schema change for it.
- **The stored document shape is unchanged** (it still has `arrangement`), so `EXTRACTION_SCHEMA_VERSION` stays 5 _(my call)_. If the builder finds that any reader needs the version to tell computed from generated values, bump it and say why in the PR.
- **Remove** the `checkConsistency` rule that marks the job unsure when the top-level arrangement is not among the openings' arrangements: it can no longer fire.
- **Unchanged readers:** `combine.ts` uses the top-level value only as a fallback when no opening states an arrangement; with the computed value that case is `unstated`, the same as the prompt's rule gave. The web match page and the typed column read the stored value as before.
- **The eval scores the computed value**, since both evals run the same pipelines (`ExtractionPipeline`, `PostPipeline`). The builder confirms this with a unit test on the scoring path.
- **Atlanta `01a284ba…` and parity-2** (both labelled `remote`, read `unstated`) may be misses inside the openings, which code cannot fix. If the eval run still misses them, the builder shows each case's openings to the owner before any prompt fix or relabel.

### 2. Post #173 "[Canberra only; NV1]": relabel _(my call, owner to confirm in review)_

Next to "[Remote or Canberra; …]", "Canberra only" means no remote: an onsite office in Canberra. Claude read `["onsite"]`, office Canberra, scope `unstated`, which is consistent with the one place rule (no remote hire to limit). The two "[Canberra only]" roles (Application Support Software Engineer, Senior Business Analyst) are relabelled `arrangement: onsite`, openings `{ ["onsite"], [city Canberra, AU], scope unstated }`, and the case note says why. Both readings reject the owner's profiles.

### 3. Four wording gaps in `prompts/system.prompt.ts` _(my calls)_

- **A required flexibility is a condition.** Today: "A duty or a flexibility is not a condition: 'Serve as a U.S.-hours escalation point', 'flexibility to shift hours toward US CST' set neither a time zone nor a place." That could drop "must be flexible to work US hours". New wording: a duty, or a flexibility the role **offers** the candidate, is not a condition. A requirement that the candidate be flexible to work some hours ("must be flexible to work US hours", "willing to work EST hours") is required: it fills `timezones` and sets no place. The builder checks the "flexibility to shift hours toward US CST" example against its source posting on dev, keeps it as the offered example if it is one, and otherwise replaces it.
- **City hours.** Today: "nor do working hours that name no zone or country ('Work Timings: 1 PM – 10 PM')". Hours named after a city ("Dubai hours", "London business hours", "overlap with Bangalore hours") take that city's offset, as the existing Dubai example already does (4..4), and set no place. Hours with no zone, country or city still set nothing.
- **Offices in two or more countries.** "A location line naming offices in two countries places the role" → "two or more countries".
- **Full openings in the Koblenz and Leidos examples**, from their golden labels:
  - "Remote, Koblenz oder Wecker (Luxemburg)" → `{ ["remote", "onsite"], [city Koblenz, DE, city Wecker, LU], scope stated [city Koblenz, DE, city Wecker, LU] }`.
  - "primarily remote; must live within commuting distance to Scott AFB, IL or Ft. Meade, MD" → `{ ["remote", "hybrid"], [city Scott AFB, US, city Fort Meade, US], scope stated [same] }`.

### 4. One role-kind rule (decision 2)

- **Shared rule, in `SYSTEM_PROMPT` "## `position`"**, worded for "a posting": `roleKind` is what the job mostly is. When the posting describes the work (duties, responsibilities, what the person does all day), the duties decide, not the title: today's listing rule, its examples ("Forward Deployed Engineer", "Solutions Engineer") and its unsure rule kept. When the posting gives only a title and a few lines of skills, as most posts do, a kind word in the title decides, and the short text does not override it: the post head's examples ("Full Stack Tech Lead" building a mobile app is `fullstack_engineer`; "AI Engineering Backend Senior" (Java, Spring Boot) is `backend_engineer`). With neither duties nor a kind word, read the skills; `unstated` only when the posting gives nothing.
- **The four post-only rules move to the shared rule**, for listings too:
  - `tech_lead` only for a lead title with no kind word ("Technical Lead"); a lead title with a kind word takes the kind ("Full Stack Tech Lead"). For a listing with duties, the duties still decide, and a lead whose duties are mostly leading engineers is `tech_lead`.
  - A role joining "AI/ML" is `ai_engineer`, unless its work or skills are training models (PyTorch, TensorFlow, MLOps): then `ml_engineer`.
  - A tester or "QA / Software Testing" role that names no test automation is `qa_manual`, not a software engineering role.
  - A consultant or administrator of a product (Denodo, IBM MQ) is `other`, not a software engineering role, unless the posting says they build software.
- **The post head keeps no role-kind rule.** Its "### Role kind in a post" section goes. A drift test in `prompt.spec.ts` fails CI if `POST_PROMPT_HEAD` contains `roleKind`, a role-kind code (`tech_lead`, `qa_manual`, `ai_engineer`, `ml_engineer`, …) or a heading about role kind, and checks that the shared prompt has each moved rule once. The assertions today's spec makes on the head move to `SYSTEM_PROMPT`.
- **Golden cases** (new, listings, golden `cases/`). The builder drafts them from dev postings, about 8 to 10 _(my call)_:
  - 3 where the title and the duties disagree (for example a "Full Stack Engineer" whose duties are mostly backend; a "Software Engineer" whose duties are mostly AI-training work; one whose duties are support, `other`);
  - 1 "Technical Lead" with duties mostly leading, 1 lead title with a kind word;
  - 2 "AI/ML" titles, one building AI features (`ai_engineer`) and one training models (`ml_engineer`);
  - 1 manual tester, 1 product consultant or administrator.

  The owner labels each one (`roleKind` and `isSoftwareEngineeringRole`, marked reviewed) before the eval. The builder also lists every existing reviewed case (listing or post) whose `roleKind` label the unified rule would change, and shows them to the owner with the new cases. No label changes without the owner.

- **Eval check:** `roleKind` is scored today in both evals but gates no bar. Add a **role-kind check** over a named list of cases, as #267's location check does: every named case must read its labelled `roleKind`.
  - Listing eval: the new cases. It informs only (decision 4).
  - Post eval: the post roles that teach the moved rules (the head's own examples where golden posts carry them, plus any existing post role labelled `tech_lead`, `qa_manual`, `ml_engineer` or a product consultant `other`). The builder picks the list from `posts/cases.json` and shows it to the owner. It gates `pass`, as the location check does.
  - Both evals also print overall `roleKind` accuracy, ungated, for comparison with #267's runs.

### Unchanged

- Matching, facts, send fit and the location rules of #267, except the four wording gaps.
- The `arrangement` order itself (onsite, hybrid, remote).
- The eval bars in code.

## Evals

Run before merge, from the main checkout's `apps/xjobs` with the worktree's `tsx`, tsconfig and script, on a pinned `claude` 2.1.314 with `DISABLE_AUTOUPDATER=1`. **The owner approves the spend before each run.** First calls after a hash change write the prompt cache, so a run costs more than the cached figures (posts about $4.5, listings about $3).

- **Post eval (gate):** every bar as today, #267's location check, and the new role-kind check pass. The passing run prints the new `EMAIL_SENDING_KEY`.
- **Listing eval (informs):** judged on the location check, the role-kind check and the same 100 old cases against #267 run 2: openingPlaces 0.99, arrangement 0.96, openingScope 0.95, sure facts contradicted 2.0%, **mainStack 0.889** (decision 3). The five arrangement cases should now read right; Atlanta and parity-2 are reported either way.
- A miss means a prompt fix and a rerun, each with the owner's OK.

## Rollout (dev)

1. Merge; the deploy turns automatic sending off (prompt hash changed).
2. No re-read _(my call)_: the computed arrangement decides no match, the wording gaps and role kind apply to new reads, and old reads age out in about two weeks. Existing rule kept: posts read on an older prompt hash cannot auto-send (`post_email_block`, `old_extraction`).
3. The owner sets the new `EMAIL_SENDING_KEY` once the deploy is live.
4. Checks after a normal collection day (read-only):
   1. New extractions: every top-level `arrangement` is one of its openings' arrangements, and no job went to review for an arrangement disagreement.
   2. `db:match-shares -- --days 1`: review share not up.
   3. New listings with "Technical Lead", "AI/ML", manual QA or product-consultant titles read the moved rules (a short query, shown to the owner).
   4. No application email to a role whose required time zone the new wording now records and the profile does not cover.

## Non-goals

- Changing the arrangement order, the matcher or send fit.
- Re-reading stored jobs.
- Measuring the mainStack spread on `main` (decision 3).
- The LinkedIn or Indeed location field as a remote scope (parked since 12-17).

## Left to the builder

- Where exactly the computed arrangement goes in the assembly code, and the function's name.
- The exact prompt wording, within the rules and examples above.
- The golden case texts, picked from dev, and the named-case lists for the role-kind checks (shown to the owner).
- Golden case file shape, from the existing cases.
