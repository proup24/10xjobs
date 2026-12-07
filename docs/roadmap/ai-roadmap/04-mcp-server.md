# 04: 10xjobs MCP server

Status: Brief (2026-12-07). Not brainstormed.

## Goal

A 10xjobs MCP server exposes a user's pipeline as tools: search jobs, read a job and its facts, explain a match or a rejection, mark a decision. The copilot (05) uses it, and so can Claude Code or any MCP client the owner runs.

## Why now

MCP is in 19% of the GenAI postings, and it gives the copilot its tools with one definition shared by every client.

## What exists

- The engine API (`/api/...`, `X-Engine-Key`), the web app's routes, and Supabase Auth with ES256 tokens.
- Search (02), match reasons (`JobMatch`, `MatchReview`), decisions (`JobDecision`).

## In scope

- An MCP server built with the TypeScript SDK, in the engine or as its own Nx app, over Streamable HTTP, with stdio for local use.
- Tools with strict input and output schemas, each acting as the calling user only (their Supabase token, RLS enforced).
- Read tools first; a write tool (mark a decision) only with a confirmation the client must show.
- Tests that one user's token can never reach another user's data.

## Out of scope

- Tools that send anything (emails, applications).
- Public access: owner-only until the API-key gate, like everything on the subscription.

## What the owner learns

MCP's tools, resources and prompts, transports, auth for remote MCP servers, tool schema design for models, and how to keep a multi-tenant boundary when an agent holds the keys.

## Open questions

- Auth: the user's Supabase token passed through, or MCP's OAuth flow?
- Inside the NestJS engine or a separate app?
