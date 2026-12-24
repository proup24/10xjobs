# ML engineer or AI engineer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The processor reads `ml_engineer` vs `ai_engineer` by main duties (making models vs building on existing models), for listings and posts, proven by owner-labelled golden cases.

**Architecture:** One prompt change, in the shared role-kind rules of `prompts/system.prompt.ts`, which both listings and posts read. Golden cases from the owner's label sheet carry `roleKindCheck: true`, which both evals already score and gate. No schema, facts, matcher or scoring change.

**Tech Stack:** TypeScript, Vitest, `claude -p` (pinned), Supabase dev (read-only SQL for case text).

**Spec:** `docs/superpowers/specs/2026-12-20-ml-vs-ai-role-design.md` (PR #270).

## What changed on `main` since the spec

PR #269 (merged 2026-12-20 08:25 UTC) did the role-kind unification the spec left for later. The post head now has **no** role-kind rule (a `prompt.spec.ts` test keeps it that way), and the AI/ML rule is one bullet in the shared list in `system.prompt.ts` ("A title joining "AI/ML" is `ai_engineer`, unless its work or skills are training models…"). #269 also added `roleKindCheck` on golden cases (`golden/role-kind-check.ts`), scored and gated in both `processor:eval` and `processor:eval -- --posts`. So:

- the spec's "Post head" section becomes **one rewritten shared bullet**, and nothing in `post-system.prompt.ts` changes;
- the spec's "a check on a named case list" is **`roleKindCheck: true`** on each new case;
- the #269 key overlap is gone: this branch starts after #269 and prints the only new key.

## Global Constraints

- `EXTRACTION_SCHEMA_VERSION` stays 5. No schema, facts, matcher, send fit or search keyword change.
- The rule's meaning is the owner's decision 1: main work makes models → `ml_engineer`; main work builds software on existing models (LLM APIs, RAG, agents, prompts, LLM evaluation of a product) → `ai_engineer`; one line on the other side does not move it; an even split is still `sure`.
- "AI" and "AI/ML" in a title are not a kind word between the two (spec, my call): the duties decide, or, in a short posting, the skills. "ML Engineer", "Machine Learning Engineer", "MLOps", "Computer Vision Engineer" titles are `ml_engineer`; "LLM Engineer", "Generative AI Engineer", "Agentic AI Engineer" titles are `ai_engineer`.
- The post head keeps no role-kind rule (existing test `one role-kind rule`).
- **The owner approves the spend before each eval run.** Post eval is the hard gate and prints `EMAIL_SENDING_KEY`; the listing eval informs; `roleKindCheck` must pass on both.
- Golden labels come only from the owner's sheet (artifact `01b14a83-40fb-4eae-b992-82728eabf735`, collection `labels`, plus the labels the owner accepted there); they count as reviewed (`reviewedBy: "owner"` on post roles).

## Review Focus

1. **An existing golden case flips.** A reviewed `ai_engineer` case whose text names PyTorch, TensorFlow or fine-tuning may now read `ml_engineer`, and an "AI/ML Engineer" post case that leaned on the title. Task 2 lists every such case for the owner before the eval.
2. **Gen AI roles that fine-tune.** "Fine-tune a model when needed", "LLM fine-tuning (SFT, DPO)" in a Gen AI post must stay `ai_engineer` (Northcorp, Covetus pattern). Pinned by the mixed AI cases in Task 2.
3. **Short "AI Engineer" posts with only ML skills** (joel-raj) must read `ml_engineer`, though the short-posting fallback says a title kind word decides. Pinned by the prompt test in Task 1 and the post case in Task 2.
4. **AI-training work stays `ai_training`.** Benchmark and eval-data jobs for coding models (Synthires) must not become `ai_engineer` or `ml_engineer`. Pinned by its listing case in Task 2.
5. **Review share.** The rule says even splits are `sure`; `db:match-shares` must not show more `review` after rollout (Task 4 check).

---

### Task 1: The main-duties rule in the shared prompt

**Files:**

- Modify: `apps/xjobs/src/modules/processor/prompts/system.prompt.ts` (the bullet starting `- A title joining "AI/ML" is`, in the `## \`position\`` list under "These kinds have their own rule")
- Test: `apps/xjobs/src/modules/processor/prompts/prompt.spec.ts` (`describe('one role-kind rule')`)

**Interfaces:**

- Produces: the new prompt text; changes `promptHash` for listings and posts.

- [ ] **Step 1: Write the failing tests** in `describe('one role-kind rule')`:

```ts
it('splits ml_engineer from ai_engineer by main duties', () => {
  for (const s of ['"AI" and "AI/ML" in a title do not choose between `ai_engineer` and `ml_engineer`', 'the larger share of the duties decides', '"explore and integrate LLMs"', '"Machine Learning Engineer"', '"Generative AI Engineer"']) expect(SYSTEM_PROMPT).toContain(s);
  expect(SYSTEM_PROMPT).not.toContain('unless its work or skills are training models');
});
```

Keep the existing `it.each` row `['AI/ML', '"AI/ML"']` (the quoted `"AI/ML"` stays exactly once).

- [ ] **Step 2: Run** `npx nx test xjobs -- prompt.spec` — expected FAIL on the new test only.

- [ ] **Step 3: Replace the AI/ML bullet** with one bullet (wording yours; it must contain the five test strings verbatim) saying:
  - `ml_engineer` when the main work makes models: training, fine-tuning or designing models, classical ML, computer vision or NLP model work, training-data and feature pipelines for them, serving and monitoring trained models (MLOps); signals PyTorch, TensorFlow, JAX, scikit-learn or Hugging Face as main tools, "train", "model accuracy", "experiments".
  - `ai_engineer` when the main work builds software on existing models: LLM APIs, RAG, agents and tool use, prompts, LLM evaluation and guardrails, AI features in a product.
  - The larger share of the duties decides; one line on the other side ("explore and integrate LLMs", "fine-tune a model when needed") does not move it. Examples: an NLP role that trains PyTorch and Hugging Face models with one LLM line → `ml_engineer`; agentic workflows on an LLM API that fine-tune a small classifier now and then → `ai_engineer`.
  - "AI" and "AI/ML" in a title do not choose between `ai_engineer` and `ml_engineer`: the duties decide, or in a short posting the skills (model-training skills → `ml_engineer`). "ML Engineer", "Machine Learning Engineer", "MLOps", "Computer Vision Engineer" are `ml_engineer` kind words; "LLM Engineer", "Generative AI Engineer", "Agentic AI Engineer" are `ai_engineer` kind words.
  - Do not touch the "Hesitating between kinds of building software" paragraph (it already makes an even split `sure`) or the AI-training paragraph.

- [ ] **Step 4: Run** `npx nx test xjobs -- prompt.spec` — expected PASS, including `keeps no role-kind rule in the post head`.

- [ ] **Step 5: Update the e2e fake if its prompt hash is pinned**: `grep -rn promptHash apps/xjobs-e2e/src/support/fake-claude` and follow what #269 did there; run `npx nx affected -t lint test typecheck`.

- [ ] **Step 6: Commit** `feat(processor): ml_engineer or ai_engineer by main duties`.

### Task 2: Golden cases from the owner's labels

**Files:**

- Create: `apps/xjobs/src/modules/processor/golden/cases/<jobId>.json` (one per listing below)
- Modify: `apps/xjobs/src/modules/processor/golden/posts/cases.json` (via the import script, then role labels)

**Interfaces:**

- Consumes: `GoldenCase` (`golden/golden.ts`: `id`, `input.{title, description}`, `expected`, `drafted`, `roleKindCheck?: true`); post role entries as in existing cases (`title`, `employer`, `applyKinds`, `contactEmail`, `facts.{roleKind, isSoftwareEngineeringRole}`, `reviewed: true`, `reviewedBy: "owner"`, `roleKindCheck: true`).

Listings (dev `normalized_jobs`; `input.title` = `title`, `input.description` = `descriptionText`, fetched read-only through the `supabase-dev` MCP; `id` = job id; `expected: { roleKind }`; `drafted.isSoftwareEngineeringRole: { value: true, reviewed: true }`; `roleKindCheck: true`):

| Job id                                 | Posting                            | roleKind                                          |
| -------------------------------------- | ---------------------------------- | ------------------------------------------------- |
| `01a27fc7-7a82-7297-bcc7-639e923cf1da` | BairesDev NLP Scientist            | `ml_engineer`                                     |
| `01a27933-5d60-748b-b9d5-d27f62398c5a` | Cells IA Head of AI                | `ml_engineer`                                     |
| `01a27fbb-6cea-71cf-9e4a-a644a4bc8839` | BairesDev Senior AI Engineer       | `ml_engineer`                                     |
| `01a27fcb-71a8-725b-93c0-e966bf630d12` | Nuvems Junior AI Engineer          | `ml_engineer`                                     |
| `01a284d3-d7a9-738a-90b8-bcab870bdd54` | Arch Systems EO/IR                 | `ml_engineer`                                     |
| `01a2742c-ec72-7131-adf2-2b3e2711aab0` | Woolpert AI/ML Engineer            | `ml_engineer`                                     |
| `01a27f72-21e7-76f8-960a-6089d4047cdd` | RBC agents with fine-tuned LLMs    | `ml_engineer`                                     |
| `01a27a4f-b2bd-72d6-8656-902e9b285cde` | Harnham LLMs + computer vision     | `ml_engineer`                                     |
| `01a27a4d-7c4f-776a-948d-671bfae8b9c0` | Databricks AI FDE                  | `ai_engineer`                                     |
| `01a27fa6-95ce-7419-98a2-46f9b52a5584` | NYTP AI/ML Engineer - Healthcare   | `ai_engineer`                                     |
| `01a27f83-0294-7398-9f63-8df3e1b61368` | Prucel Generative AI Engineer      | `ai_engineer`                                     |
| `01a284bd-a6ce-70ac-9790-0a14749bffd8` | Insight Global FDE                 | `ai_engineer`                                     |
| `01a27f81-7096-7438-a0ba-9e90c18202ed` | Synthires coding-agent evaluations | `ai_training` (`isSoftwareEngineeringRole: true`) |

Posts (post roles; `--add` takes the **parent** post job id: `select id, "parentJobId" from normalized_jobs where id in (…)`):

| Role id                                | Role                                                     | roleKind      |
| -------------------------------------- | -------------------------------------------------------- | ------------- |
| `01a27c2a-3579-70fe-9a8f-10011dd8b89d` | AI / Computer Vision Engineer (YOLO)                     | `ml_engineer` |
| `01a25b26-5b33-70a8-8dba-79f6e7c74c3e` | AI Engineer (deploy ML models, TF/PyTorch)               | `ml_engineer` |
| `01a27513-8dc5-717f-bef9-c5a0397c4422` | AI/ML Engineer (develop, train, deploy ML models)        | `ml_engineer` |
| `01a27401-f908-74ae-b721-46b6f5ebc534` | ReferCircle AI/ML & Generative AI Engineer               | `ml_engineer` |
| `01a25b5e-d068-7568-a79d-ebd17db5d72b` | TEKCOG AI / ML Engineer – Agentic AI                     | `ai_engineer` |
| `01a255be-3d74-719a-94ff-67e01c710d3b` | Fourways AI FDE                                          | `ai_engineer` |
| `01a2543d-ea78-73c4-a43b-e8b05d28526c` | Northcorp AI Engineer (Full Stack), LLM fine-tuning line | `ai_engineer` |
| `01a25b61-63dd-7438-9b7a-3d409225fa34` | Prognity AI Engineer (GenAI prototypes)                  | `ai_engineer` |

Left out on purpose (owner unsure or no duties): Ceylon Green Bees, TP RASA, Boston Children's, CIS, Maximus.

- [ ] **Step 1: Write the 13 listing case files** from the table. Mark only `roleKind` in `expected`; no other labels.
- [ ] **Step 2: Import the 8 posts**: `XJOBS_ALLOW_REMOTE_DB=1 pnpm --filter @xjobs/xjobs processor:post-golden-import -- --add <parentId> …` (dev, read-only). If a post's other roles appear, label each one's `roleKind` from its text and show them to the owner; only the table's roles get `roleKindCheck: true`. Add a `note` per post: "ML vs AI label sheet, 2026-12-20".
- [ ] **Step 3: Audit existing cases.** List every reviewed `ai_engineer` / `ml_engineer` case (9 listing, 18 + 2 post roles today) whose text names PyTorch, TensorFlow, JAX, scikit-learn, fine-tuning or MLOps, with its label and the reading the new rule gives. Show the list to the owner; change a label only on their word.
- [ ] **Step 4: Run** `npx nx test xjobs -- golden` — expected PASS (case files load and validate).
- [ ] **Step 5: Commit** `test(processor): ML vs AI golden cases from the owner's labels`.

### Task 3: Evals (owner approves each run)

- [ ] **Step 1: Ask the owner to approve** the listing run (about $3, more on a cold prompt cache), then run `pnpm --filter @xjobs/xjobs processor:eval`. Expected: `roleKindCheck: PASS` (the new 13 plus #269's marked cases); bars no worse than the last `main` run (read it from #269's PR body).
- [ ] **Step 2: Ask the owner to approve** the post run (about $4–5), then run `pnpm --filter @xjobs/xjobs processor:eval -- --posts`. Expected: overall PASS, `roleFacts.roleKindCheck: PASS`, and the printed `EMAIL_SENDING_KEY`.
- [ ] **Step 3: On a miss**, fix the prompt wording (Task 1), rerun only with the owner's OK. Record both final runs (bars, `roleKindCheck`, the key) in the PR body.

### Task 4: PR and rollout steps

- [ ] **Step 1: Open the PR** (`git push -u origin <branch>`, `gh pr create` to `main`) with: what changed, the eval results, the key, and the rollout below.
- [ ] **Step 2: Rollout section in the PR body** (spec "Rollout (dev)"; sending stays off until the re-read drains):
  1. Merge; the deploy turns automatic sending off.
  2. Dry count (read-only SQL on dev), then the owner approves the spend: jobs first seen in the last 14 days, not archived, current extraction `ai_engineer`, own or parent post text matching `pytorch|tensorflow|jax|scikit|model training|train(ing)? (deep learning |ml |machine learning )?models|fine-tun|mlops` (case-insensitive), with a `qualified` or `review` match, no `email_sends` row and no `job_decisions` row. Listings by id; post roles by parent post, only posts first seen in the last 7 days (list the ones left out). 2026-12-20: 48 listings, 26 posts, about $2.
  3. `pnpm --filter @xjobs/xjobs db:reprocess -- --job <id> …` with `XJOBS_ALLOW_REMOTE_DB=1`.
  4. After the processor drains and the matcher re-decides: the owner sets the key.
  5. Checks: BairesDev `01a27fc7-…` reads `ml_engineer` and all three `ai_engineer` profiles reject it on position; the golden jobs read as labelled on dev; the re-read share moved to `ml_engineer` is near the sheet's (about 1 in 5 of sent post roles); `db:match-shares -- --days 1` review share not up; a week later, the `ml_engineer` share among new listings that mention training.
- [ ] **Step 3: Commit nothing else.** Roadmap or memory updates go in a separate docs PR after the dev checks.
