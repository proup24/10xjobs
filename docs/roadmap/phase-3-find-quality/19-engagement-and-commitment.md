# 19: Engagement and commitment

Found 2026-12-04 on `10xjobs-dev`. Not yet brainstormed.

## Problem

The profile asks for engagements (employee, contractor, EOR, agency) and the processor extracts `engagement` and `contractMonths`, but no matching rule reads either. The contract type check alone decides, and it is a label, not the shape of the work.

Example: "Full Stack Developer (Project-Based)", Stackwrights (job `01a241d8-2a47-751d-a53c-101d1bc242f5`): "Freelance / Remote / Project-based", 6–8 weeks, quote your rate, solo or team. Extracted as contract type `freelance` (accepted by the profile), engagement `contractor` (unsure), 2 months. It qualified; the owner dismissed it as `contract`. Our `per_task` value means paid per task ("$25/task"), so a fixed-scope project has no value of its own.

Other `contract` dismissals: an equity-only founding role, a short CMS engagement.

## Open questions

- Add a fixed-scope project value (to `engagement`, or a separate commitment fact)?
- A minimum contract length on the profile, checked against `contractMonths`?
- Equity-only or unpaid roles: a junk flag or a salary rule?
- Should engagement be a filter, or only a ranking signal for slice 20?

## Suggested path

Use the fields already extracted first; extend the vocabulary only where the golden set shows a gap.
