# Send email, part 1: setup — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A user can connect their Gmail (send permission only), edit their email template (per user, with a per-profile override), set a daily cap, pause sending, order their profiles and block addresses, and sees a banner when their setup would stop sending. Nothing is sent: that is part 2.

**Architecture:** A small shared lib, `@xjobs/email`, holds the template placeholders, rendering, validation and address normalizing, so the web preview and the part 2 sender render identically. New tables live in the Prisma contract: `gmail_connections` (engine-only, the encrypted refresh token), and three user-owned tables with RLS (`email_settings`, `email_templates`, `blocked_addresses`). The engine owns Google OAuth: it builds the consent link with a sealed state, and the web app's callback route relays the code and state to the engine, which exchanges, checks scopes, encrypts and stores. The web app reads the connection's status from the engine, never the token.

**Tech Stack:** Nx 24, NestJS engine (`apps/xjobs`), Next.js web app (`apps/web`), Prisma contract + Supabase Postgres, Vitest, Node `crypto` (AES-256-GCM), Google OAuth 2.0 over `fetch` (no SDK).

**Spec:** `docs/superpowers/specs/2026-11-29-send-email-design.md` (sections "The email", "Gmail connection (part 1)", "Which profile", "Banner", "Every way sending stops").

## Global Constraints

- Nothing in part 1 sends an email or calls `gmail.users.messages.send`.
- OAuth scopes requested: exactly `https://www.googleapis.com/auth/gmail.send openid email`. A grant missing `gmail.send` is refused and nothing is stored.
- The refresh token is encrypted with AES-256-GCM under `GMAIL_TOKEN_KEY` (32 bytes, base64), set only in the engine's env. It never leaves the engine, is never logged, and is never returned by any route.
- Testing mode (`GMAIL_TESTING_MODE`, default `true`): a connection expires 7 days after consent.
- Daily cap: default 50, allowed 1–100.
- Placeholders: exactly `{role}`, `{name}`, `{linkedin}`. Any other `{…}` is refused on save.
- Default subject `Application to {role}`; default body is the owner's example (Task 1).
- Addresses are normalized: trimmed, lowercased, `+tag` removed from the local part.
- Profile order: profiles not in the stored order come after it, oldest first.
- Every user-owned row carries `userId` with RLS; `gmail_connections` has RLS on and no policies. The Prisma contract is the only schema source. UI follows `apps/web/DESIGN.md`.
- After each migration: set `libs/database/src/migrations/app/refs/db.json` `hash` to the new migration's `to` (keep invariants, add any rawSql invariant id), run `pnpm db:migrate`, regenerate `libs/database/src/supabase/database.types.ts` with `pnpm db:types`.
- No emails or other notifications to the user; status is shown in the web app only.

## Review Focus

1. **Granular consent**: Google lets the user untick `gmail.send` on the consent screen. Expected: the connection is refused with "Gmail send permission wasn't granted", nothing is stored. Test in Task 5.
2. **No refresh token**: Google returns no `refresh_token` (a re-consent without `prompt=consent`). Expected: refused, nothing stored, never a connection that can't send. Test in Task 5.
3. **A tampered, expired or someone else's state** on the callback. Expected: refused, nothing stored, and the error page doesn't say whose. Test in Tasks 4 and 5.
4. **Template edge cases**: `{Role}`, `{ role }`, an unclosed `{role`, `{{role}}`, an empty body. Expected: each refused or accepted identically by the TS validator and the DB check. Test in Tasks 1 and 2.
5. **Address edge cases**: ` Jobs+LinkedIn@Acme.COM`, `a+b+c@x.io`, `no-at-sign`, `two@@x.io`. Expected: the same normalization or refusal in TS and SQL. Test in Tasks 1 and 2.

---

## PR A: data (branch `feat/send-email-data`)

### Task 1: `@xjobs/email` lib

**Files:**

- Create: `libs/email/` (copy `libs/engine-client`'s project setup: `package.json` named `@xjobs/email` with the same `exports` shape, `tsconfig*.json`, `eslint.config.mjs`, `vitest.config.mts`); `libs/email/src/index.ts`, `src/template.ts`, `src/address.ts`
- Create: `libs/email/src/template.cases.ts`, `libs/email/src/address.cases.ts` (the input → expected tables below, exported so Task 2's db tests run the same cases)
- Test: `libs/email/src/template.spec.ts`, `libs/email/src/address.spec.ts`
- Modify: `tsconfig.base.json` (or the workspace's path setup, the same way `@xjobs/engine-client` is wired), `apps/web/package.json`, `apps/xjobs/package.json` (dependency `@xjobs/email: workspace:*`)

**Interfaces:**

- Produces:
  - `PLACEHOLDERS = ['role', 'name', 'linkedin'] as const`; `type Placeholder = (typeof PLACEHOLDERS)[number]`
  - `type Template = { subject: string; body: string }`
  - `DEFAULT_TEMPLATE: Template`
  - `SUBJECT_MAX = 200`, `BODY_MAX = 5000`
  - `validateTemplate(t: Template): { ok: true } | { ok: false; field: 'subject' | 'body'; message: string }`
  - `usedPlaceholders(t: Template): Placeholder[]`
  - `renderTemplate(t: Template, values: Record<Placeholder, string>): Template`
  - `normalizeAddress(input: string): string | null`

- [ ] **Step 1: Write the failing tests**

`template.spec.ts`:

- `DEFAULT_TEMPLATE.subject` is `'Application to {role}'`, and `DEFAULT_TEMPLATE.body` is exactly:

  ```
  Hi there,

  Reaching out regarding the {role} position you posted on LinkedIn.

  The role aligns with my expertise as a developer and with what I'm looking for.

  I have attached my resume to this email, find me on LinkedIn and feel free to connect: {linkedin}

  I'd love to chat with you and your team about the role!

  Best,
  {name}
  ```

- `validateTemplate(DEFAULT_TEMPLATE)` is `{ ok: true }`.
- Refused, each with the field named: `{Role}`, `{ role }`, `{company}`, `{role` (unclosed), `{{role}}`, an empty or whitespace-only subject or body, a subject over 200 characters, a body over 5000, a subject containing a newline.
- `usedPlaceholders(DEFAULT_TEMPLATE)` is `['role', 'linkedin', 'name']`, deduplicated, in first-use order.
- `renderTemplate` replaces every occurrence in both fields, and leaves text without braces unchanged.

`address.spec.ts`:

- `normalizeAddress('  Jobs+LinkedIn@Acme.COM ')` is `'jobs@acme.com'`.
- `normalizeAddress('a+b+c@x.io')` is `'a@x.io'`.
- `normalizeAddress('jobs@acme.com')` is `'jobs@acme.com'`.
- `null` for `''`, `'no-at-sign'`, `'two@@x.io'`, `'@x.io'`, `'a@'`, `'a@x'` (no dot in the domain), `'a b@x.io'`, and `'+tag@x.io'` (empty local part after the strip).

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run --config libs/email/vitest.config.mts`
Expected: FAIL (the modules don't exist yet).

- [ ] **Step 3: Implement `template.ts` and `address.ts`**

Validation: any `{` or `}` not part of an exact `{role}`, `{name}` or `{linkedin}` token is refused (this covers unclosed and doubled braces). Address shape: one `@`, a non-empty local part without whitespace, and a domain with at least one dot and no whitespace. Export both from `index.ts`.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run --config libs/email/vitest.config.mts` → PASS. Also `npx nx run-many -t lint typecheck -p email` → clean.

- [ ] **Step 5: Commit**

`git commit -m "feat(email): shared template and address helpers"`

### Task 2: contract, migration and db tests

**Files:**

- Modify: `libs/database/src/contract/contract.prisma` (models after `BlockedAuthor`; relations on `User`)
- Create: the migration from `pnpm --filter @xjobs/database db:migration:plan` (`libs/database/src/migrations/app/<ts>_email_setup/`), with rawSql ops for the functions and triggers
- Modify: `libs/database/src/migrations/app/refs/db.json`, `libs/database/src/supabase/database.types.ts`
- Test: `apps/db-tests/src/email-setup.db.spec.ts`

**Interfaces:**

- Consumes: Task 1's normalization and placeholder rules, mirrored in SQL.
- Produces:
  - `gmail_connections`, engine-only (RLS on, no policies):
    - `userId uuid PK → users`, cascade
    - `address text`, normalized
    - `refreshTokenCiphertext text` (base64 of iv‖tag‖ciphertext)
    - `scopes text[]`
    - `connectedAt timestamptz`, `expiresAt timestamptz NULL`
    - `status text`, check `IN ('connected','revoked')`
    - `revokedAt timestamptz NULL`
    - `sendingSince timestamptz NULL` (part 2 writes it)
    - plus timestamps
  - `email_settings`, owner select, insert and update:
    - `userId uuid PK`
    - `dailyCap int`, default 50, check `BETWEEN 1 AND 100`
    - `paused bool`, default false
    - `pausedReason text NULL`, check `IN ('user','burst')`
    - `pausedAt timestamptz NULL`, `resumedAt timestamptz NULL`
    - `profileOrder uuid[]`, default `'{}'`
    - plus timestamps
  - `email_templates`, owner select, insert, update and delete:
    - `id uuid`
    - `userId uuid`
    - `profileId uuid NULL`, FK `(profileId, userId) → profiles(id, userId)`, cascade
    - `subject text`, `body text`
    - plus timestamps
    - unique `(userId, profileId) NULLS NOT DISTINCT`
  - `blocked_addresses`, owner select, insert and delete:
    - `id uuid`
    - `userId uuid`
    - `address text`
    - plus timestamps
    - unique `(userId, address)`
  - SQL `public.normalize_email_address(text) RETURNS text`, `IMMUTABLE`: the same results as `normalizeAddress`, null when invalid.
  - SQL `public.email_template_valid(subject text, body text) RETURNS boolean`, `IMMUTABLE`, used in an `email_templates` check constraint: the same results as `validateTemplate`.
  - Trigger `blocked_addresses_normalize`, `BEFORE INSERT`: sets `NEW.address := normalize_email_address(NEW.address)`, and raises `check_violation` when that is null.
  - Trigger `email_settings_pause_bookkeeping`, `BEFORE INSERT OR UPDATE`:
    - paused turning true: sets `pausedAt = now()`, and `pausedReason = 'user'` when it is null;
    - paused turning false: sets `pausedReason = NULL` and `resumedAt = now()`.
  - RPC `public.email_preview_role() RETURNS text`, `SECURITY DEFINER`, `auth.uid()`: the role title (`roles[].title` of the post's current extraction, matched on `roleKey`, as `post_role_contact_email` does) of the user's most recent qualified `post_role` match, or null. Granted to `authenticated`.

- [ ] **Step 1: Write the failing db tests** (`email-setup.db.spec.ts`, following `post-email-pending.db.spec.ts` for setup)

- RLS: user B can't read, insert, update or delete user A's rows in `email_settings`, `email_templates` and `blocked_addresses`, and an `authenticated` client reads 0 rows from `gmail_connections` and can't write to it.
- `normalize_email_address` returns `normalizeAddress`'s result for every input in Task 1's address spec. Run every case from `@xjobs/email`'s `address.cases.ts` (Task 1).
- Inserting a `blocked_addresses` row with `'  Jobs+x@Acme.com'` stores `'jobs@acme.com'`; `'no-at-sign'` fails with `check_violation`; a second insert of `'JOBS@acme.com'` fails on the unique constraint.
- `email_templates` refuses each refused case of Task 1's template spec, and accepts `DEFAULT_TEMPLATE` (every case from `template.cases.ts`, Task 1).
- A user's template (`profileId` null) and one per profile can coexist; a second null-profile row for the same user fails.
- `email_settings`:
  - `dailyCap` 0 and 101 fail;
  - updating `paused` to true sets `pausedReason = 'user'` and `pausedAt`;
  - updating it back to false clears `pausedReason` and sets `resumedAt`;
  - a service-role update to `paused = true, pausedReason = 'burst'` keeps `'burst'`.
- `email_preview_role()` returns the title of the newest qualified post role match, and null for a user with none.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm db:test -- email-setup`
Expected: FAIL (the tables don't exist).

- [ ] **Step 3: Edit the contract, plan the migration, add the rawSql ops (functions, triggers, RPC, grants), and update `refs/db.json`**

Include a `REVOKE ALL ON gmail_connections FROM anon, authenticated` op. Write the SQL validator with plain string functions and `~` regexes, not lookarounds.

- [ ] **Step 4: Apply and regenerate**

Run: `pnpm db:migrate && pnpm db:types`, then query `pg_get_functiondef('public.normalize_email_address(text)'::regprocedure)` to confirm it applied (an un-advanced ref silently applies nothing).

- [ ] **Step 5: Run the db tests to verify they pass**

Run: `pnpm db:test -- email-setup` → PASS; `pnpm db:test` → no new failures (two known pre-existing failures in `webhooks.postgres.spec.ts` are engine-side and don't run here).

- [ ] **Step 6: Commit**

`git commit -m "feat(db): email settings, templates, blocked addresses, gmail connections"`

---

## PR B: engine Gmail connection (branch `feat/send-email-gmail`, from main after PR A)

### Task 3: env, token cipher and sealed state

**Files:**

- Modify: `apps/xjobs/src/config/environment.validation.ts` (a `gmailShape`, following `webAppShape`), `.env.example` (names only, no values)
- Create: `apps/xjobs/src/modules/gmail/crypto/token-cipher.ts`, `apps/xjobs/src/modules/gmail/crypto/oauth-state.ts`
- Test: `token-cipher.spec.ts`, `oauth-state.spec.ts` next to them; `environment.validation.spec.ts` (extend)

**Interfaces:**

- Produces:
  - Env:
    - `GOOGLE_OAUTH_CLIENT_ID?`, `GOOGLE_OAUTH_CLIENT_SECRET?`, `GMAIL_TOKEN_KEY?` (base64 that decodes to exactly 32 bytes);
    - `GMAIL_TESTING_MODE` (boolean string, default `true`);
    - `GMAIL_OAUTH_REDIRECT_URL?` (URL; the web app's `/api/gmail/callback`).
    - Gmail is "configured" only when all four optional ones are set. A partial set fails validation, naming the missing ones.
  - `encryptToken(plain: string, key: Buffer): string` and `decryptToken(sealed: string, key: Buffer): string`: AES-256-GCM with a random 12-byte IV, output base64 of iv‖tag‖ciphertext. `decryptToken` throws on any tampering.
  - `sealState(s: { userId: string; verifier: string; exp: number }, key: Buffer): string` and `openState(sealed: string, key: Buffer, now: Date): { userId: string; verifier: string } | null`: the same AES-GCM, base64url. `null` when tampered, malformed or past `exp`. The state lives 10 minutes (`STATE_TTL_MS = 600_000`).

- [ ] **Step 1: Write the failing tests**
  - Round trip.
  - Two encryptions of the same text differ.
  - A flipped byte throws (cipher) or gives `null` (state).
  - An expired state gives `null`.
  - The wrong key gives `null` or throws.
  - Env: three of the four set fails, naming the missing one; a `GMAIL_TOKEN_KEY` of 16 bytes fails.
- [ ] **Step 2: Run them to verify they fail:** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/gmail/crypto src/config`
- [ ] **Step 3: Implement with `node:crypto`**
- [ ] **Step 4: Run them to verify they pass** (same command)
- [ ] **Step 5: Commit:** `feat(gmail): token cipher, sealed OAuth state, env`

### Task 4: Google OAuth client and connections repository

**Files:**

- Create:
  - `apps/xjobs/src/modules/gmail/google/google-oauth.client.ts`
  - `apps/xjobs/src/modules/gmail/repositories/gmail-connections.repository.ts`
  - `repositories/testing/memory-gmail-connections.repository.ts`
- Test: `google-oauth.client.spec.ts`, `repositories/gmail-connections.postgres.spec.ts` (skips without `PROCESSOR_TEST_DATABASE_URL`, like `webhooks.postgres.spec.ts`)

**Interfaces:**

- Produces:
  - `GoogleOAuthClient`, with `fetch` injectable through the `GOOGLE_FETCH` token:
    - `authUrl({ state, codeChallenge }): string`: `https://accounts.google.com/o/oauth2/v2/auth` with `client_id`, `redirect_uri`, `response_type=code`, the scopes from Global Constraints, `access_type=offline`, `prompt=consent`, `include_granted_scopes=false`, `code_challenge_method=S256`.
    - `exchange(code, verifier): Promise<{ refreshToken: string | null; scopes: string[]; email: string | null }>`: POSTs to `https://oauth2.googleapis.com/token`. `email` is read from the `id_token` payload (it comes straight from Google over TLS, so the signature isn't checked). Throws `GoogleOAuthError` on a non-2xx.
    - `revoke(refreshToken): Promise<void>`: POSTs to `https://oauth2.googleapis.com/revoke`; a 400 (already revoked) resolves.
  - `GmailConnectionsRepository` (and the memory fake, with the same behavior):
    - `upsert(c: { userId; address; refreshTokenCiphertext; scopes; connectedAt; expiresAt })`: sets `status='connected'` and clears `revokedAt`.
    - `get(userId)`: returns `GmailConnectionRow | null`.
    - `delete(userId)`.
    - `markRevoked(userId, at)`: part 2 calls it on `invalid_grant`.

- [ ] **Step 1: Write the failing tests**
  - `authUrl` carries every parameter above.
  - `exchange` maps a stubbed token response; a response with no `refresh_token` gives `refreshToken: null`; a 400 throws `GoogleOAuthError` without the code in its message.
  - Repository: upsert twice keeps one row with the second address; `get` of an unknown user gives null; `markRevoked` sets the status and the time.
- [ ] **Step 2: Run them to verify they fail:** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/gmail`
- [ ] **Step 3: Implement.** The repository uses the engine's existing Postgres access, the same way `webhooks.repository.ts` does.
- [ ] **Step 4: Run them to verify they pass** (same command, plus `PROCESSOR_TEST_DATABASE_URL=… ` for the postgres spec, migrated to PR A's schema)
- [ ] **Step 5: Commit:** `feat(gmail): Google OAuth client and connections repository`

### Task 5: connection service and `me/gmail` routes

**Files:**

- Create:
  - `apps/xjobs/src/modules/gmail/services/gmail-connection.service.ts`
  - `apps/xjobs/src/modules/gmail/gmail.controller.ts`
  - `apps/xjobs/src/modules/gmail/dto/*.ts`
  - `apps/xjobs/src/modules/gmail/gmail.module.ts`
  - `apps/xjobs/src/modules/gmail/index.ts`
  - `apps/xjobs/src/modules/gmail/README.md`
- Modify: `apps/xjobs/src/app/app.module.ts` (import `GmailModule`)
- Test: `gmail-connection.service.spec.ts`, `gmail.controller.spec.ts`

**Interfaces:**

- Consumes: Tasks 3 and 4.
- Produces (all `@UseGuards(UserGuard)`, `@ApiSecurity(ENGINE_KEY_AND_BEARER)`, like `SearchesController`; a 503 `{ message: 'gmail_not_configured' }` when the env isn't configured):
  - `POST /api/me/gmail/start` → `{ url: string }`
  - `POST /api/me/gmail/finish` with body `{ code: string; state: string }` → `GmailStatus`, or 400 with `message` one of `'state_invalid' | 'send_not_granted' | 'no_refresh_token' | 'no_email' | 'google_refused'`
  - `GET /api/me/gmail` → `GmailStatus`
  - `DELETE /api/me/gmail` → `GmailStatus` (status `none`)
  - `type GmailStatus = { status: 'none' | 'connected' | 'expired' | 'revoked'; address: string | null; connectedAt: string | null; expiresAt: string | null }`. `expired` when `expiresAt <= now`. The token is never part of it.

- [ ] **Step 1: Write the failing tests** (service with the memory repo, a fake Google and a fixed clock)
  - `start` gives a URL whose `state` opens to the caller's user id, with a 43–128 character verifier whose S256 hash is the URL's `code_challenge`.
  - `finish` with a valid state and a grant including `gmail.send` stores an encrypted token (the stored text decrypts to the refresh token and doesn't contain it), the normalized address and `expiresAt = connectedAt + 7 days`. It returns `connected`.
  - With `GMAIL_TESTING_MODE=false`, `expiresAt` is null.
  - `finish` refusals, each storing nothing:
    - a state sealed for another user → `state_invalid`;
    - an expired or tampered state → `state_invalid`;
    - scopes without `gmail.send` → `send_not_granted`;
    - `refreshToken: null` → `no_refresh_token`;
    - `email: null` → `no_email`;
    - `GoogleOAuthError` → `google_refused`.
  - A second `finish` with another Gmail replaces the first (one row, the new address).
  - `GET` reports `expired` once the clock passes `expiresAt`, and `revoked` after `markRevoked`.
  - `DELETE` calls `revoke` with the decrypted token, then deletes; a `revoke` failure still deletes, and is logged without the token.
  - Controller: no bearer → 401; env not configured → 503 `gmail_not_configured`.
  - No log line written during these tests contains the refresh token, the code or the state (capture the logger).
- [ ] **Step 2: Run them to verify they fail:** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/gmail`
- [ ] **Step 3: Implement.** The verifier is 32 random bytes, base64url.
- [ ] **Step 4: Run them to verify they pass** (same command)
- [ ] **Step 5: Commit:** `feat(gmail): connect, finish, status and disconnect routes`

### Task 6: sending status route

**Files:**

- Create: `apps/xjobs/src/modules/gmail/services/sending-status.service.ts`, a `GET /api/me/sending` handler in `gmail.controller.ts`, its DTO
- Test: `sending-status.service.spec.ts`; extend `gmail-connections.postgres.spec.ts` for the read

**Interfaces:**

- Produces: `GET /api/me/sending` → `SendingStatus = { gmail: GmailStatus; paused: boolean; pausedReason: 'user' | 'burst' | null; missing: Array<'name' | 'linkedin'> }`.
  - `paused` and `pausedReason` come from `email_settings`, false and null when there's no row.
  - `missing` lists the placeholders that any of the user's templates use (their stored ones, or `DEFAULT_TEMPLATE` when they have none) and that have no value: `name` when `users.name` is blank, `linkedin` when there's no `contacts` row of kind `linkedin` (the primary one is preferred, otherwise the oldest).
  - Part 2 adds the kill switch and the burst numbers to this same type.

- [ ] **Step 1: Write the failing tests**
  - No rows: `{ gmail: none, paused: false, pausedReason: null, missing: ['name','linkedin'] }` for a user with no name or LinkedIn.
  - A template without `{linkedin}` and a user without LinkedIn: `missing` doesn't include `linkedin`.
  - A burst pause reports `pausedReason: 'burst'`.
- [ ] **Step 2: Run them to verify they fail:** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/gmail`
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run them to verify they pass** (same command)
- [ ] **Step 5: Commit:** `feat(gmail): sending status route`

### Task 7: engine-client methods and the runbook

**Files:**

- Modify: `libs/engine-client/src/client.ts`, `libs/engine-client/src/index.ts`, `deploy/engine/README.md` (a "Gmail" section)
- Test: `libs/engine-client/src/client.spec.ts`

**Interfaces:**

- Consumes: Tasks 5 and 6.
- Produces, on `EngineClient`:
  - `gmailStart(): Promise<EngineResult<{ url: string }>>`
  - `gmailFinish(input: { code: string; state: string }): Promise<EngineResult<GmailStatusView>>` (400 → `{ kind: 'invalid', message }`)
  - `gmailStatus(): Promise<EngineResult<GmailStatusView>>`
  - `gmailDisconnect(): Promise<EngineResult<GmailStatusView>>`
  - `sendingStatus(): Promise<EngineResult<SendingStatusView>>`
  - `GmailStatusView` and `SendingStatusView` mirror Task 5's and Task 6's types.

- [ ] **Step 1: Write the failing tests** (following the existing `client.spec.ts` cases)
  - Each method sends the engine key and the bearer, and maps 200, 400, 401, 503 and malformed JSON.
  - Only the call name and outcome are logged, never the code or the state.
- [ ] **Step 2: Run them to verify they fail:** `npx vitest run --config libs/engine-client/vitest.config.mts`
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run them to verify they pass** (same command)
- [ ] **Step 5: Write the runbook section.** It covers:
  - creating the Google Cloud project;
  - the OAuth consent screen: External, Testing, the owner as a test user, scopes `gmail.send`, `openid`, `email`;
  - a Web OAuth client with the redirect URI `${WEB_APP_URL}/api/gmail/callback`;
  - the engine env names, and how to make the key (`openssl rand -base64 32`);
  - the 7-day reconnect;
  - that revoking happens at `myaccount.google.com/permissions`.
- [ ] **Step 6: Commit:** `feat(engine-client): Gmail and sending status calls; runbook`

---

## PR C: web (branch `feat/send-email-web`, from main after PR B)

### Task 8: Gmail callback route and the Sending page

**Files:**

- Create:
  - `apps/web/src/app/api/gmail/callback/route.ts`
  - `apps/web/src/app/(app)/preferences/sending/page.tsx`
  - `apps/web/src/app/(app)/preferences/sending/actions.ts`
  - `apps/web/src/lib/preferences/sending.ts`
  - `apps/web/src/components/preferences/gmail-card.tsx`
  - `sending-settings-form.tsx`
  - `profile-order.tsx`
  - `blocked-addresses-section.tsx`
- Modify: `apps/web/src/lib/preferences/titles.ts` (`sending: 'Sending'`), `apps/web/src/components/preferences/preferences-nav.tsx` (the item after Webhook)
- Test: `route.spec.ts`, `actions.spec.ts`, and a `*.spec.tsx` for each component

**Interfaces:**

- Consumes: Task 7's client methods; the PR A tables through the user's Supabase client; `normalizeAddress` from `@xjobs/email`.
- Produces:
  - Route `GET /api/gmail/callback?code&state`:
    - no session → redirect to `/sign-in`;
    - `?error=…` from Google → redirect to `/preferences/sending?gmail=cancelled`;
    - otherwise calls `gmailFinish` and redirects to `/preferences/sending?gmail=connected`, or `?gmail=<message>` on `invalid`, or `?gmail=unavailable`.
    - The code and state never appear in a redirect URL or a log.
  - Server actions:
    - `connectGmail()`: calls `gmailStart`, then `redirect(url)`;
    - `disconnectGmail()`;
    - `saveSendingSettings({ dailyCap, paused })`: upsert `email_settings`, dailyCap a whole number from 1 to 100;
    - `saveProfileOrder(ids: string[])`: only the user's published profile ids, in the order given;
    - `blockAddress(input: string)`: refused with "Enter an email address." when `normalizeAddress` is null;
    - `unblockAddress(id: string)`.
- Page sections, top to bottom:
  1. **Gmail**: "Connect Gmail" when the status is none, or "Connected as x, connection expires on <date>", with Reconnect and Disconnect. Expired and revoked states show "Reconnect". It explains in one line that 10xjobs can only send, not read.
  2. **Daily limit**: a number input, 1–100.
  3. **Pause sending**: a switch. A burst pause reads "Paused itself after an unusual number of emails"; turning the switch off is the Resume.
  4. **Profile order**: published profiles with up and down buttons: "The first profile that matches a post sends its resume and template."
  5. **Never email these addresses**: add and remove, like Blocked authors.
  - The `?gmail=` result shows as a one-line notice, with copy for each message: `send_not_granted`: "Gmail didn't grant send permission. Connect again and keep 'Send email on your behalf' ticked."; `no_refresh_token`, `no_email`, `google_refused`, `state_invalid`: "Gmail couldn't be connected. Try again."; `cancelled`: "Gmail wasn't connected."; `unavailable`: "The engine is unavailable. Try again shortly."

- [ ] **Step 1: Write the failing tests**
  - The route redirects for each case above, and the redirect never carries the code or the state.
  - The actions refuse a cap of 0, 101 and 1.5, and an invalid address; `saveProfileOrder` drops ids that aren't the user's published profiles.
  - The components render each Gmail status, the burst pause line, and the notice copy for each `?gmail=` value.
- [ ] **Step 2: Run them to verify they fail:** `npx vitest run --config apps/web/vitest.config.mts src/app/api/gmail "src/app/(app)/preferences/sending" src/components/preferences`
- [ ] **Step 3: Implement**, following `blocked-authors/page.tsx` and `blocked-authors-section.tsx` for structure, `components/ui` only.
- [ ] **Step 4: Run them to verify they pass** (same command)
- [ ] **Step 5: Commit:** `feat(web): Gmail connection and Sending preferences`

### Task 9: email template editor (user and per profile)

**Files:**

- Create:
  - `apps/web/src/app/(app)/preferences/email-template/page.tsx`
  - `apps/web/src/app/(app)/preferences/profiles/[profileId]/email/page.tsx`
  - `apps/web/src/lib/preferences/email-template.ts`
  - `apps/web/src/components/preferences/template-editor.tsx`
- Modify: `titles.ts` (`emailTemplate: 'Email template'`, `email: 'Email'`), `preferences-nav.tsx` (the user item after Sending; an "Email" profile tab after Resume)
- Test: `email-template.spec.ts`, `template-editor.spec.tsx`

**Interfaces:**

- Consumes: Task 1 (`DEFAULT_TEMPLATE`, `validateTemplate`, `renderTemplate`, `PLACEHOLDERS`), PR A's `email_templates` and `email_preview_role()`.
- Produces:
  - `loadTemplate(supabase, profileId: string | null): Promise<{ template: Template; source: 'default' | 'user' | 'profile' }>`:
    - for a profile: its own row, otherwise the user's row, otherwise the default;
    - for the user (null): their row, otherwise the default.
  - Actions:
    - `saveTemplate(profileId: string | null, t: Template)`: `validateTemplate`, then upsert;
    - `useOwnTemplate(profileId)`: copies the effective user template into a profile row;
    - `useUserTemplate(profileId)`: deletes the profile row.
  - Editor:
    - subject and body fields;
    - the placeholder list with one-line meanings (`{role}`: the role's title from the post; `{name}`: your name; `{linkedin}`: your LinkedIn link);
    - a live preview rendered with `renderTemplate`: role from `email_preview_role()` or `'Senior Full Stack Engineer'`, name from `users.name`, linkedin from the primary `contacts` LinkedIn row, and a visible "missing" marker where a value is absent;
    - the validation error under its field.
  - The profile page shows "Uses your email template" and a "Use a different template for this profile" button, or the editor with "Use my email template instead".

- [ ] **Step 1: Write the failing tests**
  - `loadTemplate`'s fallback order.
  - Saving `{company}` shows the field error and writes nothing.
  - The preview updates as the user types.
  - The missing-name marker shows when `users.name` is blank.
  - Switching a profile to its own template copies the user's, and switching back deletes the row.
- [ ] **Step 2: Run them to verify they fail:** `npx vitest run --config apps/web/vitest.config.mts src/lib/preferences/email-template src/components/preferences/template-editor`
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run them to verify they pass** (same command)
- [ ] **Step 5: Commit:** `feat(web): email template editor with per-profile override`

### Task 10: sending banner and roadmap

**Files:**

- Create: `apps/web/src/components/layout/sending-banner.tsx`, `apps/web/src/lib/sending/banner.ts`
- Modify: `apps/web/src/app/(app)/layout.tsx` and `apps/web/src/components/layout/app-shell.tsx` (a `sending?: Promise<SendingStatusView | null>` prop, not awaited, like `admin`); `docs/roadmap/phase-4-social-posts/05-send-email.md` ("Part 1 built" with the PR numbers)
- Test: `banner.spec.ts`, `sending-banner.spec.tsx`

**Interfaces:**

- Consumes: `sendingStatus()` from Task 7.
- Produces: `bannerFor(s: SendingStatusView, now: Date): { text: string; href: string; action: string } | null`, checked in this order:
  1. `revoked`: "Gmail disconnected." Action "Reconnect", `/preferences/sending`.
  2. `expired`: "Your Gmail connection expired." Action "Reconnect".
  3. `connected` and `expiresAt - now <= 2 days`: "Your Gmail connection expires on <weekday, date>." Action "Reconnect".
  4. `paused` with `burst`: "Sending paused itself after an unusual number of emails. Check Applications, then resume." Action "Resume", `/preferences/sending`.
  5. `paused` with `user`: "Sending is paused." Action "Resume".
  6. `missing` includes `name`: "Add your name so emails can be signed." Action "Add", `/preferences/contacts`. `linkedin`: "Add your LinkedIn link for your email template." Action "Add", `/preferences/contacts`.
  7. Otherwise null, including `none` (not connected isn't a stop before switch-on; the Sending page invites it).
  - An unavailable engine renders no banner.

- [ ] **Step 1: Write the failing tests:** `bannerFor` for each case above, the order when several apply (revoked beats paused), the 2-day boundary (exactly 2 days shows; 2 days and 1 minute doesn't), and an unavailable engine giving no banner.
- [ ] **Step 2: Run them to verify they fail:** `npx vitest run --config apps/web/vitest.config.mts src/lib/sending src/components/layout/sending-banner`
- [ ] **Step 3: Implement**, using `components/ui` only.
- [ ] **Step 4: Run them to verify they pass**, then `npx nx affected -t lint test build typecheck` → green.
- [ ] **Step 5: Commit:** `feat(web): sending banner; roadmap part 1 built`

---

## After merge (owner)

1. Follow the runbook's Gmail section: the Google Cloud project, the Testing consent screen with yourself as test user, the Web client with the redirect `${WEB_APP_URL}/api/gmail/callback`, and the four engine env values on the hosted server.
2. Connect Gmail from `/preferences/sending`, check the address and expiry date, and disconnect and reconnect once.
3. Check that `gmail_connections` has one row whose ciphertext doesn't contain the token (read-only MCP: `select "userId", address, status, "expiresAt" from gmail_connections`; never select the ciphertext into chat).

Part 2 (sending) gets its own plan once part 1 is merged, from the same spec.
