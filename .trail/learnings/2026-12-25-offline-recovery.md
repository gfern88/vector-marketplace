---
title: Restore into a fresh stopped project
date: 2026-12-25
author: Codex
id: l-p9dr
scope: repo
status: active
touches:
  - scripts/recovery.py
  - scripts/platform.sh
  - Tests/recovery-drill.sh
---
## Decided
Restore into a fresh stopped project with scripts/recovery.py because a PostgreSQL transaction cannot roll back Docker volume writes. Keep an incomplete marker until both inventories match.

## Tried and ruled out
Generating a new platform key for the replacement database leaves retained encrypted fields unreadable. Check the escrowed key before creating any workspace volumes.

## Watch out
The dashboard JSON export cannot recover accounts or the worker queue. Run Tests/recovery-drill.sh on an isolated daemon and keep the archive digest separate.
