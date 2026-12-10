# Post location inference: revision (phase 3 slice 21)

Date: 2026-12-09. Status: **building (PR [#238](https://github.com/proup24/10xjobs/pull/238))**. Review complete (2026-12-09): all 16 cases ruled; P6 and P8 settled while planning; plan: `docs/superpowers/plans/2026-12-09-post-location-inference-revision.md`.

Base spec: `docs/superpowers/specs/2026-12-09-post-location-inference-design.md` (built in #232). This file collects every decision, tweak and problem found after the merge. Where it disagrees with the base spec, this file wins.

## Decisions

### D1. Notice-period wording is not a place clue (already merged, #234)

"Immediate joiners", "notice period of 30 days" and the like set no place. The owner never approved this clue; it reached the prompt from the base spec's clue list. #234 removed it from the post prompt and added a dated correction to the base spec.

### D2. "CTC" on its own is not a place clue (already merged, #234)

Gulf and UK posts use "cost to company" too. India now comes only from ₹, INR, LPA or LPM pay.

### D3. Hashtags are used for nothing; drop `placeHint`

The owner reads `placeHint` next to an implied place as "the reason the place was implied", which it is not, and is not sure hashtags should be used for anything. Decision:

- Remove the role-level `placeHint` field from the post model output, the stored post document, the post assembler, the golden scoring (`PostScore.placeHints`, the report line, `failuresOf`'s `placeHint (reported)`) and the golden case labels.
- Old stored post documents that carry a `placeHint` key must still parse (read and drop it, or keep it optional and unread): no `POST_SCHEMA_VERSION` bump.
- The post prompt says hashtags (which reach Extract without `#`) are ignored for location: they set no place, no requirement, no sponsorship. Keep the sentence that tag words arrive as a run of joined words at the end, so the model can recognise them as tags.
- The base spec's decision 2 (store hints) is reversed.

### D4. The reason for an inference is the clue's quote (no new field)

Every implied place already carries the clue's own words as the opening's `quote`, and the matcher reason shows it (`implied by "PKR 400,000 – 800,000 / month"`). That quote is the reason for the inference. No new field for now. A named clue type (`interview_city`, `local_pay`, `ir35`, `401k`, `same_line`) was considered and deferred: it would add a field to the openings that listings share.

### D5. Confirmed scope of D3 and D4 (owner, 12-09)

`placeHint` is removed, not repurposed as an inference reason. The clue's quote stays the only reason. Hashtags stay in the text the model reads and are still read by the verdict rules (a staffing tag wall is not a junk sign); they are ignored for location only. Stripping hashtags at ingest and a named clue type were both considered and declined for now.

## Golden case rulings (cases 150–165)

Rulings are collected on the review page (artifact "Golden case rulings", db collection `rulings`) and copied here.

| Case | Rule tested                                                | Ruling                                                                                                                                                                                                                 |
| ---- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 150  | ₹ LPM pay, stated cities win                               | Accept                                                                                                                                                                                                                 |
| 151  | (was) notice period                                        | Change: opening remote, no place (`unstated`), per D1. Email label keeps the real address (see P1).                                                                                                                    |
| 152  | in-person interview city (Pune)                            | Accept                                                                                                                                                                                                                 |
| 153  | PKR pay → PK                                               | Change: role 1 "Senior AI & MLOps Engineer (Agentic Workflows)" → `ai_engineer` (skills are agents, LLM inference, vector stores; no model training, so the prompt's own rule gives `ai_engineer`). Location accepted. |
| 154  | Outside IR35 → GB                                          | Accept                                                                                                                                                                                                                 |
| 155  | time-zone line (UAE timings) → UTC+4, no place             | Accept as hiring: a hiring-vs-junk toss-up, which the prompt records as hiring, unsure. Employer ChatSink is a judgment call: the model must not be scored wrong for employer null (see P6).                           |
| 156  | country hashtag (StartupIndia) sets nothing                | Accept; hint label dropped (D3)                                                                                                                                                                                        |
| 157  | country hashtag (egyptjobs) + phone number set nothing     | Accept; hint label dropped (D3)                                                                                                                                                                                        |
| 158  | (was) city hashtag PuneJobs                                | Change: junk, `funnel`, roles `[]`: a training and placement institute holding the application link behind "comment INTERESTED or DM us". Hashtags are covered by 156 and 157.                                         |
| 159  | staffing tag wall sets nothing                             | Accept; hint label dropped (D3). The guard against reading tags as US statuses.                                                                                                                                        |
| 160  | +91 phone, a country named as domain knowledge set nothing | Accept                                                                                                                                                                                                                 |
| 161  | "Offshore / Remote", bare phone, hiring tag set nothing    | Accept                                                                                                                                                                                                                 |
| 162  | stated "Work Authorization: OPT" → US work permit          | Accept; hint label dropped (D3). Pairs with 159.                                                                                                                                                                       |
| 163  | 401k → US                                                  | Accept                                                                                                                                                                                                                 |
| 164  | same-line borrow ("Remote / Bengaluru (Hybrid)")           | Accept; hint label dropped (D3); "US Team Shift Overlap" left unlabelled (P8)                                                                                                                                          |
| 165  | a stated place wins over a pay clue (label, not implied)   | Accept; the note's notice and hint lines are moot after D1 and D3                                                                                                                                                      |

Effect of D3 on the cases: every `placeHint` label goes. Cases 156–159 (country, city and US staffing hashtags) become tests that hashtags set nothing: the opening stays placeless and no requirement is added.

## Problems found

- **P1. Ingest keeps the dash in "Mail:-address"** (case 151: stored as `-nagurbi@timecodeglobal.com`). If the model copies the parsed address, `contactEmailExact` (bar 1.0) fails on that case once reviewed. Fix the ingest parser rather than label the wrong address.
- **P2. The model used hashtag words as a place clue on dev** ("ImmediateJoiners ServingNotice" quoted as the clue for an implied India). D1 and D3 remove both the clue and the hint; the golden cases 156–159 must show no place from tags.
- **P3. Unreviewed golden cases block every post bar** (`summarizePosts`), contrary to the base spec ("new unreviewed cases cannot block it"). The eval that prints the new `EMAIL_SENDING_KEY` can only pass once cases 150–165 are reviewed. Sending is off on dev from the #232 deploy until then.
- **P4. Clues pointing at two countries have no golden case**: no dev post had them (checked 12-09).
- **P5. The rule "an interview or the work held in person in a named city"** is wider than the owner's example (interview only). The owner kept it (12-09).
- **P6. Golden labels cannot mark a field as "either answer is right".** Case 155's employer (ChatSink or none) is a judgment call, but the golden set scores `employer` exactly. The plan should let a case leave such a field unscored (or accept a set of answers), so judgment calls do not count as misses. **Settled (owner, 12-09, while planning):** see P9: `employer` is not scored at all, so no scoring change. The label type makes `employer` optional (absent: a judgment call, never scored), case 155 drops its `employer`, and the processor README states the rule that applies to every scored label: an absent label is not scored.
- **P7. A time-zone line clears limbo only when the hours do not fit.** The matcher rejects a remote opening whose time zones miss the profile's range; when they fit, the location check stays unknown (no place), so the role still hangs. Expected, but the rollout check "share now placed or time-zoned" must count only time-zone rejects as cleared.
- **P8. A vague time-zone line has no labelling rule.** "US Team Shift Overlap" (case 164) is a time-zone line by the prompt, but US hours span UTC-5 to UTC-8, and the prompt does not say what range to write. The case leaves it unlabelled (unscored). The plan should decide the rule (a range, or nothing) and label it. **Settled (owner, 12-09, while planning):** a line asking for a country's hours with no zone named ("US Team Shift Overlap", "US hours", "US time zones") takes that country's span; for the US the continental span -8..-5 (daylight saving ignored, as elsewhere). It goes in the post head next to the time-zone line rule, not in the listing prompt (listings stay unchanged). Being posting-wide, it goes on every opening: case 164 labels -8..-5 on both. Accepted consequence: a remote opening with only US hours is rejected on time zones for a profile outside -8..-5.

- **P9. The post golden set never scores `employer`** (found 12-09 while planning). `scorePost` compares the verdict, contact emails, role count, role facts and `placeHint`, never `employer`; P6 assumed it scored exactly. So case 155's judgment call could never count as a miss. Settled with P6.
- **P10. Fixing P1 changes stored post records.** `sortLinks` runs at normalize time, so the fix bumps `NORMALIZER_VERSION` 11 → 12 and the rollout runs `db:renormalize` on dev (it sends nothing to Process). Extractions that already copied a dash-prefixed address stay until their post is reprocessed. Only one golden case (151) has such an address.

- **P11. Case 155 may cost a `hiringKept` miss by design** (found 12-09 while planning). The ruling expects hiring, unsure, but `hiringKept` counts only sure hiring. With 98 hiring cases after case 158 turns junk, the 0.95 bar allows 4 misses, so one expected miss fits. The plan changes nothing here; the owner confirms by approving the plan.

- **P12. The assembler disagreed with the P1 fix** (found 12-09 in the branch's final review). `containsAddress` counted a leading mark as part of a longer address, so a quote `Mail:-addr` with the clean address failed the extraction. Fixed in this branch: the assembler finds addresses with the ingest email pattern.

- **P13. Only the US has a written span.** The country-hours rule (P8) names the US span alone; another multi-zone country's hours ("Canada hours", "Australia hours") are left to the model. No golden case has one. Revisit if one shows up on dev.

- **P14. Case 77 fails `contactEmailExact` with all 166 cases reviewed** (found 12-09 in this branch's full post eval). Cemzo posts 15 unpaid intern roles (4 engineering, 11 not) with one email, careers@cemzo.in; the model extracts 7 of the 15, so the role count misses and 8 roles get no email: `contactEmailExact` 98.5% over 65 cases against a bar of 1, and the key is not printed. Every other bar passes; owner-reviewed cases alone pass all three bars. Not caused by this revision: the same miss is in the 12-09 19:59 run on main before it (`held-copies-web` worktree report), while the 12-01 runs passed. The model kept the 7 engineering and testing roles and dropped all 8 non-engineering ones: the post prompt said "one entry per distinct role" and that a non-software role makes the post `hiring`, but never that a non-software role is recorded. **Settled (owner, 12-09): a prompt fix.** The roles section now says to record every role, software or not (with `isSoftwareEngineeringRole: false`), and never to leave one out.

## Operations (agreed, not code)

- Done 12-09: after #234 deployed, the 24 posts whose implied quote was notice-period wording were reprocessed on dev (none quoted "CTC" alone). Recheck once the first reprocess (270 posts) finishes, since posts processed before the #234 deploy may still carry the clue.
- After the review: apply the rulings to `cases.json`, then (owner's yes) the full post eval, then the owner sets the printed key on the hosted engine.
