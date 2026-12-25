---
title: Preserve the expected sale price during inventory edits
date: 2026-12-25
author: Codex
id: l-dealprice
scope: repo
status: active
touches:
  - build.py
  - Web/today.js
  - Tests/integration/focus.spec.ts
---
## Decided
The Linux deal calculator saves the expected sale price in resale. Keep ask as the listing price. Inventory edits synchronise resale only when the asking price changes.

## Tried and ruled out
The original inventory form copied ask to resale on every save, so changing a description could silently undo a confirmed estimate.

## Watch out
The form and inline stock editor have separate save paths. Check both when updating the Linux build substitutions. Exercise the Review, Cards and Table views with a sale estimate that differs from the asking price.
