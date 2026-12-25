---
title: Keep provider sessions separate and correct trip shares by difference
date: 2026-12-25
author: Codex
id: l-p5travel
scope: repo
status: active
touches:
  - Web/travel.js
  - Web/linux.js
  - Web/australia.js
  - apps/platform/connections.ts
  - apps/platform/calendars.ts
---

## Decided

Route authenticated provider requests through the gateway. Keep provider credentials outside dashboard snapshots. When correcting trip totals in Analytics, adjust each sale by the difference between old and new travel shares.

## Tried and ruled out

The search dialog prevented interaction with the calculator behind it. Close the search dialog before opening the calculator. Ticking the acquisition confirmation must preserve the calculated result.

## Watch out

Cover the full synthetic listing path through acquisition and sale. Pending OAuth state alone cannot establish calendar availability. Exercise repeated and missing local times around daylight-saving changes.
