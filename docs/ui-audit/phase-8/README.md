# Linux dashboard follow-up

25 December 2026 · Offline verification of the three P1 findings in the [original review](../README.md)

| Finding | Change | Verification |
|---|---|---|
| Competing workflows | Discover and Activity use Find listings. Connections opens the Linux settings page. Pickups lands on confirmed bookings. Unavailable native actions and sample buying limits are removed from the Linux workflow. | Opened each destination in the browser. Escape returned focus to the queue opener. Missing locality or radius blocked submission and offered setup. |
| Unverified actions | Independent status checks keep unverified actions disabled. A section can recover without resubmitting a prompt or booking. | Simulated AI, CLI, spending, calendar and booking-list failures. Verified disabled submits, partial availability, draft preservation, retries and revoked booking access. |
| Mobile inventory | Compact navigation, card-first layout and scrollable stock table with a pinned item name. | At 320, 390 and 430 px, the first card was in view. Arrow keys scrolled the table. The item and final column remained visible at the far edge. |

## Accessibility

The dashboard declares Australian English. The location calculator has one named dialog. Admin actions are grouped by member, and keyboard focus follows the member when polling reorders the list. Reduced-motion styles, visible focus and larger mobile controls apply to the dashboard.

Automated axe-core checks reported no violations under the selected WCAG A and AA rules for sign-in, administration, desktop and mobile inventory, search, location, the table and integrations. These checks do not certify accessibility. Screen reader, physical device and live desktop checks remain open.

## Evidence

[Desktop inventory](desktop.png) · [Mobile administration](admin.png)

![390 px inventory with the complete first card](mobile.png)

![320 px table at its right edge with the item name pinned](tableend.png)

## Test boundaries

The offline run passed 67 existing Node tests, 79 Linux Node tests, 17 Python tests and 18 browser tests. The Compose-only noVNC smoke test was skipped. The review used isolated PostgreSQL, SQLite, a simulated provisioner and synthetic service responses. No live provider or Marketplace validation was performed.
