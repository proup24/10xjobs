# Markdown emphasis in quote matching

Date: 2026-12-14. A revision after the remote location tiers work (`2026-12-11-remote-location-tiers-design.md`, PR #246). It applies to the processor's quote checks for LinkedIn posts and listings. It does not apply to the email writer.

## Why

Automatic emails are off on dev. Since #246, the gate key changed with the new prompt, and no post eval has passed. The last full `processor:eval -- --posts` run (2026-12-13, prompt `d8d80c7f`, `claude` 2.1.314) passed every location bar and `wrongSends`. It failed `hiringKept` and `contactEmailExact`. The main single cause was golden post **#80**, which failed to generate on all three tries:

```
document from generation rejected: verdict.quote: not found in the post
```

#80 is written in markdown:

```
**REMOTE OPPORTUNITY | FORWARD DEPLOYED ENGINEER (FDE) **
**Company:** Joblet-AI
**Location:** Remote (Worldwide)
### What You'll Do
```

The model quotes what it reads, so it writes `Company: Joblet-AI` or `REMOTE OPPORTUNITY | FORWARD DEPLOYED ENGINEER (FDE)`, without the markers. `normalizeForQuote` (`processor/rules/validate.ts`) folds Unicode (NFKC), quote marks, dashes, invisible characters, spaces and case, but not markdown markers. The quote is then "not in the post". For the verdict quote, the post assembler throws (`post-assembler.service.ts`, a hard check), and after three tries the post is lost.

This is flaky, not a prompt regression. On a single-case run, #80 failed on try 1 and passed on try 2, because which line the model quotes varies. The code involved has not changed since before the tiers work. Only 4 of the 166 golden posts use markdown bold (58, 76, 80 and 160), but real LinkedIn posts written with AI tools increasingly do. A lost post is a missed right job (anti-goal 2). For listings, the same miss clears the quote and marks the fact unsure, which weakens decisions for no reason.

## Decided

1. **Quote matching ignores markdown emphasis and heading markers**: `*` and `#`, on both sides (the post text and the quote). After that, the text is compared exactly as today.
2. **Only the processor's quote checks change**:
   - the listing quote checks (`checkQuotes` in `validate.ts`);
   - the post verdict hard check and the post role quote checks (`post-assembler.service.ts`).

   `normalizeForQuote` itself does not change, because it has other users. The email writer (`email/writer/check-draft.ts`) keeps today's matching. A writer value it accepts goes into an email word for word, so `**Joblet-AI**` must not pass there.

3. **`_` and backticks are not folded.** `_` appears in email addresses (`first_last@…`). The post assembler finds addresses in a normalized quote (`EMAIL_RE` on `normalizeForQuote(quote)`), and the email writer checks `___` blanks. `__bold__` and `` `code` `` are rare in posts, so we leave them as they are.
4. **The verdict check stays hard.** A verdict quote that is truly not in the post still rejects the generation. Only the comparison gets fairer. Turning the verdict quote into a soft check (clear it and mark it unsure) is a separate question with sending risk, and not part of this.
5. **No prompt change, so no new key from the change itself.** The email gate key (`emailGateKey`) is built from the post prompt hash, the schema version and the model, not from this code. A full post eval that passes on the current prompt (`d8d80c7f`) prints a key that is valid in production after this ships.

## Design

In `processor/rules/validate.ts`, beside `quoteFinder`:

- `stripEmphasis(s)` removes every `*` and `#`. The existing `normalizeForQuote` then collapses the spaces this can leave behind, as in `(FDE) **` → `(FDE)`.
- The processor's quote checks use a finder that applies `stripEmphasis` to both the haystack and each quote, then compares with `normalizeForQuote` as today. This can be `quoteFinder(text, { ignoreEmphasis: true })` or a separately named function; the builder chooses. The email writer's call stays on the default (no folding).

Every processor call site in decision 2 uses the folding finder. A `grep` for `quoteFinder(` must show the email writer as the only call site that does not fold.

Two calls made while planning (2026-12-14, owner approved):

- **The employer name stays strict.** The post assembler also uses its finder to check a role's employer _name_ (`inText(employer.name)`), which is not a quote: it becomes the role job's `companyName`. That check keeps today's matching, so a name written as `**Joblet-AI**` is still dropped. The grep rule above therefore reads: the email writer and the post assembler's employer-name finder are the only non-folding call sites.
- **A quote that is empty after folding is not found.** `**` or `###` alone would otherwise match any post, and the verdict check would pass on it.

Quotes are stored as the model wrote them. Only the comparison changes, so nothing is rewritten in stored documents or shown differently on the web.

`#` is folded wherever it does not follow a letter, digit, `_` or `+`, so headings and hashtags fold. `#hiring` in the post and `hiring` in a quote now match, and `#hiring` in a quote still matches `#hiring` in the post. `C#` and `F#` keep their `#` (final review, 2026-12-14): folding it would let a quote `strong C# experience` match a post that asks for C, and keep a wrong tech requirement `sure`. Since both sides fold, a match can only get easier, and only where the quote's words are all in the post in that order.

## Test cases

Unit tests in `validate.spec.ts` and `post-assembler.service.spec.ts`:

| Post text                                                    | Quote                                                   | Found?                          |
| ------------------------------------------------------------ | ------------------------------------------------------- | ------------------------------- |
| `**Company:** Joblet-AI`                                     | `Company: Joblet-AI`                                    | yes (no today)                  |
| `**REMOTE OPPORTUNITY \| FORWARD DEPLOYED ENGINEER (FDE) **` | `REMOTE OPPORTUNITY \| FORWARD DEPLOYED ENGINEER (FDE)` | yes (no today)                  |
| `### What You'll Do`                                         | `What You'll Do`                                        | yes (no today)                  |
| `**Company:** Joblet-AI`                                     | `**Company:** Joblet-AI`                                | yes (as today)                  |
| `We are #hiring now`                                         | `We are hiring now`                                     | yes                             |
| `Company: Joblet-AI`                                         | `Company: Acme`                                         | no                              |
| `email first_last@acme.io`                                   | `first_last@acme.io`                                    | yes; the address is still found |

- The post assembler: #80's full text with verdict quote `Company: Joblet-AI` assembles, and does not throw `verdict.quote`.
- The email writer: `check-draft` still refuses a company value `**Joblet-AI**` when the post has `**Company:** Joblet-AI` (the value carries markers into the email). A test pins this.

## Shipping

One small PR: the code, the tests, and a line in the processor README ("Quotes" or wherever the quote checks are described). No migration, no version bumps: `FACTS_VERSION`, the schema and the prompt stay as they are. No reprocessing, because stored documents are unchanged.

Then, before or after merge, one full `processor:eval -- --posts` on the current prompt, with `claude` pinned at 2.1.314. The global install keeps being auto-updated to 2.1.346, so use a private 2.1.314 install first on `PATH` and print `claude --version` before and after. If every bar passes, set the printed `EMAIL_SENDING_KEY` on the hosted engine. That turns automatic sending back on.

If that run still fails only on #155 (a recorded toss-up label: "AI Engineers (Remote — UAE Timings)", apply to a gmail address), the owner relabels #155 or waives it. Nothing else in this spec changes.

## Rollout checks (dev)

- After the key is set: the first automatic emails go out (`email_sends` rows move to `sent`), and none of them is for a tier-3 role.
- Over a week: the processor's `verdict.quote` generation failures in `db:analyze` drop. Today they are at the existing level; no baseline exists yet, so record the first week's count.

## Non-goals

- Making the verdict quote a soft check.
- Folding `_`, backticks, links or other markdown.
- Any change to the email writer's checks.
- Relabelling golden cases (#155 and 10807 are the owner's call).
