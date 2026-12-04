# 23: Dismissal report

Found 2026-12-04 on `10xjobs-dev`. Not yet brainstormed.

## Problem

The owner gives a reason for every dismissal (location, work authorization, company, stack, role, contract, languages, seniority, salary, other), but nothing reads them back. They are the best measure of matching quality there is: each one is a job that qualified and shouldn't have.

Owner's 156 dismissals on 2026-12-04: location 67, work authorization 38, company 26, stack 9, role 5, contract 3, languages 3, seniority 2, salary 2, other 1.

## Suggested path

A read-only report (a `db:analyze` section or its own command): dismissals per reason, per channel and per week, and for each one the check that passed and should have caught it (and on what value). Each slice above is judged by whether its reason shrinks.
