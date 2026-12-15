# 25: Stack reading

Found 2026-12-14, after the stack rules went live (PRs 243 and 245). Of the owner's 92 stack dismissals in the last 30 days, 81 now reject by themselves and 11 still qualify.

**Built** (2026-12-15; rollout checks in [26](26-friday-rollout-checks.md)). [Spec](../../superpowers/specs/2026-12-14-stack-reading-design.md) and [plan](../../superpowers/plans/2026-12-14-stack-reading.md) (2026-12-14). Two independent PRs: PR 1 matcher (rule 2 counts a framework by the language it implies, `db:vocab --implies`, matcher v19), PR #254; PR 2 reading (platform as `main`, golden cases), PR #255 (owner label review and listing eval before merge).

## Background

The [stack matching spec](../../superpowers/specs/2026-12-12-stack-matching-design.md) replaced the stack score with three rules:

1. **Built on:** none of the job's `main` technologies is in your main stack → reject.
2. **Required language:** a required language you don't have → reject.
3. **Otherwise:** pass, with "Missing: X, Y".

Its [plan](../../superpowers/plans/2026-12-12-stack-matching.md) had a Part C (Task 7) that changed the reading inside location PR 3. PR 246 shipped schema v5 without it, so the prompt still teaches importance bands and has no rule for platforms.

## What the 11 show

- **Platform jobs (3):** Twilio Flex, NetSuite, SharePoint. The old reading put the platform under `must`, not `main`, so rule 1 never sees it.
- **A framework stands in for its language (6):** five .NET-shop jobs and Rails. The reading lists `dotnet` or `rails`, not `csharp` or `ruby`, and rule 2 only looks at units made of languages.
- **Other (2):** one fully covered posting, and one Node.js/Angular job missing Angular.

The 11 job ids on dev, all on the owner's fullstack profile (open one at `/applications?status=dismissed&job=<id>`):

| Group     | Job                                                    | Id                                     |
| --------- | ------------------------------------------------------ | -------------------------------------- |
| Platform  | Twilio Flex Solutions Engineer                         | `01a1f043-1042-762a-be20-963823a051bb` |
| Platform  | NetSuite Developer                                     | `01a1e43b-8a5e-768f-a22b-a993747b5abe` |
| Platform  | Sr. SharePoint Developer                               | `01a1e5f3-ab58-72de-8052-460d9a8bd10a` |
| Framework | Senior Software Engineer (.NET / React)                | `01a25f72-5878-74ba-9836-7649a75768f3` |
| Framework | Senior Full Stack .NET Developer                       | `01a25b5a-52f2-755a-86c5-38c89d67a5e5` |
| Framework | Full Stack .NET Developer                              | `01a25b59-ddee-75fd-8adf-ed593cf2c1a2` |
| Framework | Full Stack .NET Developer                              | `01a25607-43b9-7510-a280-4fb5fc72a5ef` |
| Framework | Full Stack Developer (Backend Focus), Azure DevOps     | `01a255bf-caad-750e-be44-11a5a016b6d0` |
| Framework | Jr Ruby on Rails Developer                             | `01a1e518-f5c3-7755-bf98-38624efd3884` |
| Other     | Développeur Fullstack Senior (Node.js/Angular)         | `01a273ff-52e1-70d3-909a-9d497de76b71` |
| Other     | HS3 – Full Stack Game Developer (TS/JS), fully covered | `01a25b03-997a-7553-b367-9112919a481d` |

## Direction (owner, 2026-12-14)

**Prompt only.** The prompt changes. The schema stays v5: `importance`, `domain` and `years` stay in v5, unused by the matcher. There is no v6 and no rereading.

### In scope

- **Reading.** Teach in both prompts (`system.prompt.ts`, `post-system.prompt.ts`):
  - When the job is built on a platform or product (Twilio Flex, NetSuite, Salesforce, Shopify, SAP), that platform is `main`. JavaScript or React used to customise it is `must`.
  - List 1 to 3 `main` requirements.
  - Add golden cases for Twilio Flex and NetSuite. The golden bars must hold.
- **Matching, open for the brainstorm.** Rule 2 could treat a required framework as its language when the framework implies a language the user lacks (`dotnet → csharp`, `rails → ruby`, `spring → java`, `laravel → php`). It needs no prompt change and no paid eval, and covers 6 of the 11.

### Not in scope

- Dropping `importance`, `domain` and `years` (a schema v6).
- Rereading old jobs.

## Order constraint

Automatic sending is off until a passing `processor:eval -- --posts` run prints a new `EMAIL_SENDING_KEY`. The post-quote-markdown revision (spec on branch `docs/post-quote-markdown`, not yet on `main`) is waiting for that run. A prompt change after that run probably needs another paid run (about $3). So land this slice's prompt change before the key run, and let one run cover both. Confirm the order with the owner.

## Questions for the brainstorm

1. The framework rule:
   - Is it in this slice?
   - What is the exact rule: which implies count, and what about a framework required alongside its language?
   - What wording should the reason use?
2. Is the platform sentence enough, or does the prompt need a short list of platform families?
3. Should "1 to 3 main" be prompt-only (stack spec decision: no retry check), or also checked?
4. One PR or two: the matcher rule first (no eval), then the prompt?
5. Rollout checks: the 11 dismissals re-decided, platform jobs read after deploy reject by rule 1, and the stack review share stays the exception.
