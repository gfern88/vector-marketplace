---
title: Check the final account policy at the gateway
date: 2026-12-25
author: Codex
id: l-p7policy
scope: repo
status: active
touches:
  - apps/platform/server.ts
  - Tests/integration/platform.spec.ts
---
## Decided
Set the account content policy in apps/platform/server.ts because Fastify takes precedence over raw response headers. Load the dashboard bridge from its same-origin URL in browser tests.

## Tried and ruled out
A static file response callback did not override the generic policy held by Fastify. Testing the actual returned header caught the mismatch.

## Watch out
An inline test script bypasses the normal loading path. Verify the account entry page and both calendar return pages, then check that recovery actions still work.
