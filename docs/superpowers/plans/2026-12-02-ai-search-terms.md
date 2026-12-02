# AI Search Terms Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `langfuse`, `bedrock` and `llmops` become searchable tech tags, so profiles that list them search for them.

**Architecture:** Same pattern as PR #113. Add entries to `TECHNOLOGY_TERMS`; the job board, post searches (`SEARCH_SPELLINGS`) and the web's `isSearchableTech` all read it. `bedrock` gets a two-spelling override. `langfuse` and `llmops` are new seed tags, because a spec requires every `TECHNOLOGY_TERMS` key to be seeded. Bump `QUERY_SEARCH_RECIPE_VERSION`. Dev's vocabulary is changed by the owner with `db:vocab`, outside the code: the seed never changes an existing row's status.

**Tech Stack:** TypeScript, Vitest, Nx.

**Spec:** `docs/superpowers/specs/2026-12-02-ai-search-terms-design.md`

**Linear ticket:** none (this project uses no ticket tracker).

## Global Constraints

- New `TECHNOLOGY_TERMS` entries, tag → term: `langfuse` → `langfuse`, `bedrock` → `aws bedrock`, `llmops` → `llmops`. Put them next to the other AI entries (after `langgraph`).
- `SEARCH_SPELLINGS` override: `bedrock: ['aws bedrock', 'amazon bedrock']`.
- New seed tech tags in `libs/database/src/seeds/vocab/seed-data.ts`, next to `bedrock`: `{ code: 'langfuse', label: 'Langfuse', aliases: [] }` and `{ code: 'llmops', label: 'LLMOps', aliases: ['llm ops', 'mlops/llmops'] }`. `bedrock`'s aliases become `['aws bedrock', 'amazon bedrock']`.
- `QUERY_SEARCH_RECIPE_VERSION`: 14 → 15.
- Still not searchable: `mcp`, `llamaindex`, `crewai`, `langsmith`, `litellm`, and every concept tag. "Evals" is not a tag.
- No reprocess of old jobs _(user)_.
- Work in worktree `/home/lab/apps/10xjobs-ai-terms-spec` on `feat/ai-search-terms`, which already holds the spec. Push only with `git push -u origin feat/ai-search-terms`, and open the PR with `gh pr create --base main`.

## Review Focus

1. Bare `bedrock` must never be searched (it was dropped as ambiguous on 2026-11-21). Only the two quoted phrases are. Test in Task 1 (`searches bedrock only as aws or amazon bedrock`).
2. A post search with `bedrock` gets two spellings, which count toward `POST_MAX_OPERATORS` (5). They must land in the same group, as `llm`'s do. Test in Task 1, added next to the existing `llm` case.
3. The 2026-11-21 test that lists `bedrock` among the dropped tags must be updated, not deleted. `chromadb`, `seo`, `mcp`, `html` and `css` stay unsearchable. Test in Task 1.
4. The web stack picker marks `langfuse` searchable once the tag is approved. Test in Task 1.
5. A profile whose packed LinkedIn keyword now passes 319 characters or 25 terms splits into more sets, and no technology is dropped. The packer specs cover it. Check builder counts on dev after `db:regenerate` (rollout).

---

### Task 1: Search wording and seed tags for langfuse, bedrock and llmops

**Files:**

- Modify: `libs/database/src/enums/technology-terms.ts`
- Modify: `libs/database/src/seeds/vocab/seed-data.ts`
- Modify: `apps/xjobs/src/modules/queries/builders/search-spellings.ts` (`OVERRIDES` gains `bedrock`)
- Modify: `apps/xjobs/src/modules/queries/builders/recipe.ts` (version 15)
- Test: `libs/database/src/seeds/vocab/seed-data.spec.ts`, `apps/xjobs/src/modules/queries/builders/search-spellings.spec.ts`, `apps/xjobs/src/modules/queries/builders/recipe.spec.ts`, `apps/xjobs/src/modules/queries/channels/channels.spec.ts` (pinned hash), `apps/xjobs/src/modules/queries/channels/linkedin_keyword.spec.ts`, `apps/xjobs/src/modules/queries/posts/recipes.spec.ts`, `apps/web/src/lib/setup/load.spec.ts`

**Interfaces:**

- Produces: `isSearchableTech(code)` is true for `langfuse`, `bedrock` and `llmops`; `searchSpellings('bedrock')` returns `['aws bedrock', 'amazon bedrock']`; `QUERY_SEARCH_RECIPE_VERSION === 15`.

- [ ] **Step 1: Write the failing tests**
  - `seed-data.spec.ts`: in `the agreed tags are searchable and the dropped ones are not`, add `langfuse`, `bedrock` and `llmops` to the agreed list and remove `bedrock` from the dropped list. Add `seeds langfuse and llmops as tech tags`: both codes appear in `codes('techTags')`.
  - `search-spellings.spec.ts`, `searches bedrock only as aws or amazon bedrock`: `searchSpellings('bedrock')` equals `['aws bedrock', 'amazon bedrock']`.
  - `linkedin_keyword.spec.ts`, `quotes both bedrock phrases`: `linkedinKeyword(['engineer'], searchSpellings('bedrock'))` equals `'(engineer) AND ("amazon bedrock" OR "aws bedrock")'`.
  - `posts/recipes.spec.ts`: next to `llm's two spellings count toward the operator limit`, add `bedrock's two spellings stay in one group`, built the same way, with `bedrock` in place of `llm`.
  - `recipe.spec.ts`: version assertions become `15`. Recompute the three pinned channel hashes and the `channels.spec.ts` pinned hash, and update their comment to v15.
  - `load.spec.ts`, `marks langfuse searchable`: techs `langfuse` and `seo` give `searchable: true` and `false`, following the pattern of `marks the new tags searchable`.
- [ ] **Step 2: Run** from `apps/xjobs`: `CI=1 npx vitest run src/modules/queries`. From `libs/database`: `CI=1 npx vitest run src/seeds`. From `apps/web`: `CI=1 npx vitest run src/lib/setup`. Expected: FAIL (terms missing, version 14).
- [ ] **Step 3: Implement** the three terms, the `bedrock` override, the seed tags and aliases, and the version bump.
- [ ] **Step 4: Run** the three commands again and expect PASS. Then `npx nx run-many -t lint test build typecheck`. Postgres specs need `PROCESSOR_TEST_DATABASE_URL`; without it they skip.
- [ ] **Step 5: Commit** `feat(queries): search langfuse, aws/amazon bedrock and llmops, recipe version 15`.
- [ ] **Step 6: PR.** Push and open it. The body says old jobs are not reprocessed, and gives this rollout:
  1. On dev, before or with the merge (owner, with the main `.env` and `XJOBS_ALLOW_REMOTE_DB=1`): `db:vocab -- techTags approve langfuse`, `approve llmops`, `alias aws_bedrock --to bedrock`, `alias amazon_bedrock --to bedrock`, `alias mlops_llmops --to llmops`.
  2. After the engine deploys: `pnpm --filter @xjobs/xjobs db:regenerate` on dev. Compare builder counts per channel before and after; an extra LinkedIn run per tick is the cost signal.
  3. A week later: `pnpm --filter @xjobs/xjobs db:spellings -- --days 7`. Drop a wording that brings in almost nothing, with another version bump.
  4. Whether an approval or alias codes old jobs' requirements or only new extractions: say which, from reading `vocab.ts` and the processor's code lookup.
