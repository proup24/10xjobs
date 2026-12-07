# 05: Job copilot agent

Status: Brief (2026-12-07). Not brainstormed.

## Goal

The owner can ask the web app things like "which of today's matches fit my AI experience best, and why?" or "why was this job rejected, and was that right?", and a LangGraph.js agent answers by using the MCP tools, shows its steps, and asks before it changes anything.

## Why now

Agents, tool calling and LangGraph are the most-requested framework skills in the postings. This slice puts slices 02 to 04 together into one agent.

## What exists

- The MCP server (04), search (02), tracing (03).
- The `claude -p` wrapper, which runs on the engine only, not on Vercel.

## In scope

- A LangGraph.js graph in the engine: plan, call tools, observe, answer; typed state; a step limit; a checkpointer so a thread survives restarts and can be resumed; a human approval step before any write tool.
- Model calls through `claude -p`, returning JSON that the graph validates against a schema; a malformed answer is retried, then fails the step.
- Streaming the agent's steps and answer to a copilot panel in the web app.
- Threads stored per user under RLS; every run traced in Langfuse (03).
- An eval set of questions with expected tool calls and answers, run as a Langfuse dataset.

## Out of scope

- Agents that apply or email on their own.
- Multi-agent setups: one graph is enough to learn the patterns.
- Access for anyone but the owner (`ADMIN_USERS`) before the API-key gate.

## What the owner learns

Agent loops built by hand (not hidden behind a provider's tool-calling API), LangGraph state, edges, checkpointing and interrupts, structured output and retries, streaming, and evaluating agents by their trajectories.

## Open questions

- Is `claude -p`'s latency per call acceptable for a chat loop of several steps, or should a step plan several tool calls at once?
- Where does the checkpointer store state: Postgres (LangGraph's Postgres saver) or Redis?
- How does the graph call tools: through the MCP server over HTTP, or in-process with the same tool code?
