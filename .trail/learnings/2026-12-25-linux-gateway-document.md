---
title: Restart the gateway when the Linux document changes
date: 2026-12-25
author: Codex
id: l-p8layout
scope: repo
status: active
touches:
  - build.py
  - apps/platform/server.ts
  - Web/linux-layout.css
---
## Decided
Restart the test gateway after changing the Linux HTML in build.py because apps/platform/server.ts loads index.html once when the gateway starts. Verify layout with the actual served stylesheet.

## Tried and ruled out
A browser reload picked up new CSS alongside old HTML. The dashboard lost its compact layout because the new body selector did not match.

## Watch out
Exercise the stock table after a fresh load and after editing. Other tables use the same base class with different column orders, so keep the sticky item column specific to stock.
