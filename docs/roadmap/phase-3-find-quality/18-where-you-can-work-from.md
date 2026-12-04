# 18: Where you can work from

Found 2026-12-04 on `10xjobs-dev`. Not yet brainstormed. Covers both channels.

## Problem

Location matching asks "does the job's place overlap a place on the profile?" in either direction. For a remote job the real question is "can someone living where the user lives take it?". The profile's remote list reads as "markets I'd like", the job's place means "where you must be", and nothing ties either to the user's residence.

- Owner's 668 qualified listings (7 days to 12-04): 191 remote US, 50 LATAM + ZA, 40 Poland, 29 UK, then Brazil, Spain, Portugal, Romania. Only 68 (10%) have a remote place that contains Morocco.
- All 668 passed work authorization only because the listing stated no requirement: "remote, US" rarely says "US work authorization required"; the place is the requirement.
- Of the owner's 156 dismissals, 67 are for location and 38 for work authorization (two thirds).

## Open questions

- Should a remote job pass only when its place contains the user's residence (country, its regions, worldwide), with a separate list of places the user can legally work in?
- Does a single-country remote job imply a work authorization requirement for that country, unless it says contractor, international, or EOR?
- How should the profile's remote list change in the UI without breaking existing profiles and searches (the list also drives the LinkedIn searches)?
- Are time zones a fit signal or only a filter?

## Suggested path

Brainstorm together with slice 20 (tiers), so the profile change ("where I can legally work" versus "what I'd prefer") is made once.
