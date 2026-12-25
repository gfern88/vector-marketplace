---
title: Guard automated reviews and calendar bookings against duplicate retries
date: 2026-12-25
author: Codex
id: l-p6reviews
scope: repo
status: active
touches:
  - apps/api/worker.ts
  - apps/platform/ai-automation.ts
  - apps/platform/bookings.ts
---
## Decided
In apps/api/worker.ts commit search results before AI review and key the operation by job UUID. In apps/platform/bookings.ts commit a review state before provider requests.

## Tried and ruled out
Retrying a request after losing acknowledgement can double charge or duplicate a pickup. Keep ambiguous outcomes for review.

## Watch out
Use synthetic provider responses, verify opt-in, and test the search count separately from provider attempt counts.
