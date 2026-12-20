# ML engineer or AI engineer: main duties decide

Date: 2026-12-20. Status: design, awaiting owner approval. Takes the AI/ML part of the role-kind follow-up that `2026-12-19-remote-place-rule-design.md` left open (its decision 10); the rest of that follow-up stays open. Decisions marked _(owner)_ are the owner's from the 2026-12-20 session; _(my call)_ marks calls made while writing.

## Why

Job `01a27fc7-7a82-7297-bcc7-639e923cf1da`, "NLP Scientist - Remote Work" at BairesDev, asks for "4+ years of experience in Machine Learning Engineering or Natural Language Processing". The duties are to build and train deep learning models in PyTorch or TensorFlow and to design NLP models with Hugging Face Transformers, BERT and GPT. Its one Gen AI line is "Explore and integrate Large Language Models (LLMs)". Claude (`claude-sonnet-5-5`, schema 5) read it as `ai_engineer`. All three `ai_engineer` profiles on dev qualified it on position. Its stack check then listed it as missing "pytorch or tensorflow" and "Hugging Face Transformers", the job's two main skills, because those profiles are built around LLMs, LangChain/LangGraph, MCP and RAG.

The cause is a gap in the listing prompt. `prompts/system.prompt.ts` says role kind is "what the job mostly is, judged from the responsibilities", but gives no line between `ml_engineer` and `ai_engineer`. The post head has one ("A title joining "AI/ML" is `ai_engineer`, unless its skills are training models (PyTorch, TensorFlow, MLOps): then `ml_engineer`"), but it covers only "AI/ML" titles, and listings never see it. The listing golden set has 9 `ai_engineer` cases and no `ml_engineer` case, so no eval would catch the drift.

Measured on dev, jobs first seen in the 14 days to 2026-12-20:

- 1,315 listings read `ai_engineer`. 432 of them mention model training in their text (PyTorch, TensorFlow, training models, fine-tuning), but only 4 do so without also mentioning LLMs or Gen AI. So the misreads are mixed postings like BairesDev, not pure training jobs, and no keyword rule can sort them: someone has to judge which duties are the main ones.
- Not archived, with training words: 547 listings and 157 post roles. 101 listings and 65 post roles are qualified or in review for some profile. **48 listings and 26 post roles (26 parent posts)** have no email sent and no decision yet.
- 26 application emails went to `ai_engineer` post roles whose post mentions training. Most of the titles read as Gen AI ("AI Engineer (Generative AI / LLM)"), and some don't ("AI / Computer Vision Engineer (Python)"). How many were ML-led is unknown until labelled (see Golden sets).
- No published profile targets `ml_engineer` (3 `ai_engineer`, 1 backend, 1 fullstack). On today's profiles the change can only turn an `ai_engineer` pass into a rejection.

Anti-goals this serves: applying to the wrong jobs, and generic emails to roles whose main skills the sender doesn't have. The opposite anti-goal binds too: a Gen AI product role that also fine-tunes a model, or names PyTorch next to its LLM work, must stay `ai_engineer`.

## Decided by the owner

Do not reopen these.

1. **Main duties decide** _(owner)_. If the job's main work is building, training or fine-tuning models (PyTorch, TensorFlow or JAX model code, Hugging Face training, classical ML, computer vision models, MLOps for trained models), it is `ml_engineer`. If its main work is building software on top of existing models (LLM APIs, RAG, agents, prompts, evaluation of an LLM product), it is `ai_engineer`. A mention of the other side does not decide it. BairesDev is `ml_engineer`.
2. **The AI vs ML rule only** _(owner)_. One rule, written once in the shared job-posting rules, used by listings and posts. The rest of role-kind unification (title vs duties, the tech-lead, manual-QA and product-consultant post rules) stays a later spec.
3. **Re-read the recent affected jobs** _(owner)_, after a dry count and the owner's OK on the spend (see Rollout).

## Approaches considered

- **A. Prompt rule, new jobs only.** Stored misreads stay qualified and sendable until they age out (about 2 weeks).
- **B. Prompt rule, then re-read what can still reach the user (chosen, decision 3).** About $2 of Claude calls on top of the eval.
- **C. Code rule in facts or the matcher: required training frameworks turn `ai_engineer` into `ml_engineer`.** Free, but the measurement shows tags can't tell the two apart: "Generative AI Engineer" postings name PyTorch, and 428 of 432 training-word listings also name LLM work. Dropped.

## Design

No schema, facts or matcher change. `EXTRACTION_SCHEMA_VERSION` stays 5. Both prompt hashes change, so the deploy turns automatic sending off until the owner sets the new `EMAIL_SENDING_KEY`.

### Shared job-posting rules (`prompts/system.prompt.ts`)

Right after the `position.value.roleKind` paragraph, add an **"ML engineer or AI engineer"** rule (wording is the builder's, meaning fixed by decision 1):

- `ml_engineer`: the main work makes models. Training, fine-tuning or designing model architectures, feature and training-data pipelines for those models, classical ML, computer vision or NLP model work, serving and monitoring trained models (MLOps). Signals: PyTorch, TensorFlow, JAX, scikit-learn or Hugging Face as the main tools; "train", "fine-tune", "model accuracy", "experiments".
- `ai_engineer`: the main work builds software on existing models. LLM APIs, RAG, agents and tool use, prompts, LLM evaluation and guardrails, AI features in a product. Signals: OpenAI or Anthropic APIs, LangChain, LangGraph, vector stores, "agents", "copilots".
- **Mixed postings: the larger share of the duties and requirements wins**, sure. One line on the other side ("explore and integrate LLMs"; "fine-tune a model when needed") does not move it. Examples: BairesDev → `ml_engineer`; "build agentic workflows on Claude, fine-tune a small classifier now and then" → `ai_engineer`.
- An even split between the two is still building software, so it is not unsure (the existing "hesitating between kinds of building software … is not unsure" line covers it). Pick the closer one.
- A research role whose output is papers, with no model shipping, stays as today. This rule does not touch `other` or `ai_training`.

### Post head (`prompts/post-system.prompt.ts`)

The "### Role kind in a post" paragraph keeps "a kind word in the role's title decides", but the AI/ML sentence changes _(my call)_. "AI" and "AI/ML" in a title don't separate the two kinds, because "AI" is the umbrella word both use. For those titles the shared rule decides from the role's skills and text, the same way as for listings. "ML Engineer", "Machine Learning Engineer", "MLOps" and "Computer Vision Engineer" titles are `ml_engineer`, and "LLM Engineer", "Generative AI Engineer" and "Agentic AI Engineer" titles are `ai_engineer`, as kind words. The old "title joining AI/ML … unless training" sentence is removed, since the shared rule replaces it. The unit test that keeps location rules out of the post head stays as it is. This spec adds no new post-only rule.

### Unchanged

The role-kind enum, the matcher's position check, stack matching, send fit, the search keywords (`queries/builders/keywords.ts`, `posts/words.ts`), and every other role-kind rule.

## Golden sets

**Labelling first** _(my call)_. Before touching the prompt, the builder draws about 30 dev jobs from the training-word set: listings and post roles, read `ai_engineer`, both sent and unsent, including the 26 sent post roles. The owner labels each `ml_engineer` or `ai_engineer` on a sheet like the 12-19 one. Owner labels count as reviewed. The labels also answer how many of the 26 emails went to ML-led roles.

From the labels:

- Listings (golden `cases/`): BairesDev `01a27fc7-7a82-7297-bcc7-639e923cf1da` → `ml_engineer`, plus at least 4 more `ml_engineer` and at least 4 mixed `ai_engineer` cases (Gen AI roles that name PyTorch or fine-tuning). The 9 existing `ai_engineer` cases keep their labels. The builder lists any whose reading the rule would change and shows them to the owner before the eval.
- Posts (golden `posts/`): at least 3 `ml_engineer` roles and 3 mixed `ai_engineer` roles, with their parent posts. The 2 existing `ml_engineer` and 18 `ai_engineer` post cases keep their labels unless the owner relabels them.

`roleKind` is scored today but gates no bar. The eval also requires **every new case above to read its labelled role kind** _(my call)_, as a check on a named case list, like the 12-19 location check, not a new global bar.

`processor:eval` (listings) and `processor:eval -- --posts` run before merge, on the pinned `claude`. **The owner approves the spend before each run.** The first run after a prompt hash change costs more than the cached figures (listings about $3, posts about $4–5). The gate is as the owner set it on 2026-12-19: the post eval must pass and prints the `EMAIL_SENDING_KEY`, and the listing eval informs the merge. On top of that, this change's role-kind check must pass on both sets.

## Rollout (dev)

Sending stays off until the re-read has drained, the same order as 12-19.

1. Merge. The deploy turns automatic sending off (prompt hash changed).
2. **Re-read** _(owner, decision 3; spend approved after a dry count)_: jobs first seen in the last 14 days, not archived, read `ai_engineer`, whose text (or parent post's text) mentions model training, and that have a `qualified` or `review` match with no email sent and no decision. For post roles, re-read the parent posts. Only posts first seen in the last 7 days can be re-read (`--job` skips older ones silently), and the dry count lists the posts it leaves out. On 2026-12-20 that was 48 listings and 26 parent posts: about 48 × $0.032 + 26 × $0.021 ≈ **$2**. Run with `db:reprocess -- --job <id> …`.
3. Once the processor has drained and the matcher has re-decided, the owner sets the key the passing post eval printed.
4. Checks:
   1. BairesDev reads `ml_engineer` and is rejected on position by all three `ai_engineer` profiles.
   2. The labelled cases read as labelled on dev.
   3. Among the re-read jobs, the share that moved to `ml_engineer` is in line with the labelled sample.
   4. `db:match-shares -- --days 1`: the review share has not gone up.
   5. A week later: the share of `ml_engineer` among new listings that mention training, against today's 0 of 4 `ai_engineer` pure-training listings and the mixed ones the labels marked ML.

## Non-goals

- The rest of role-kind unification (12-19 decision 10): title vs duties for every kind, and the tech-lead, manual-QA and product-consultant post rules.
- An `ml_engineer` profile or search change. The search keywords stay as they are.
- Any matcher, facts or stack-matching change.

## Left to the builder

- The exact prompt wording, within decision 1.
- **Overlap with PR #269** (one-place follow-ups, open): both change `system.prompt.ts` and the prompt hash. Whichever merges second rebases, reruns the post eval for its key, and the owner sets only the last key.
