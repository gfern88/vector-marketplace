# Option 5 · Linux application design QA

## Scope and evidence

Compared the selected Today mockup to the compiled Linux application in Chrome using an isolated SQLite fixture. The dashboard opened at 1487 × 1058 CSS pixels, density 1. Both images are 1487 × 1058 pixels. The state was Today with three tasks, Perth WA, the turntable selected and A$168.00 estimated profit. Only the fixture contains sample items.

Evidence paths in the accompanying review archive

- `reference.png` is the selected fifth image, originally `exec-975d2bd5-0b2c-4bcf-bc3a-0759ab265482.png`.
- `today.png` is the application capture. `comp.png` compares the full desktop views at the same scale, reference on the left.
- `prices.png` compares matching 558 × 435 detail regions at native resolution. The calculation and primary button align. The application retains AUD cents.
- `todayphone.png`, `small.png`, `pickup.png`, `pickwide.png`, `stock.png`, `stockphone.png`, `table.png`, `sales.png`, `signin.png`, `admin.png` and `adminphone.png` cover the remaining offline checks.

## Findings and corrections

1. The first phone capture showed overlapping navigation and insufficient contrast on the empty-state action. A selector hid the menu while the flexible tabs collapsed alongside the brand. The brand and menu now occupy one line with independently sized tabs below. Agenda styles take precedence over the legacy button palette. The 320 and 390 pixel captures and accessibility checks confirmed the fix.
2. The desktop comparison retained the rail, apricot selection, photo, primary action and task order. The Linux preview intentionally hides Discover, provides access to attention items and settings, and uses a missing-photo label when no image exists. The authenticated platform retains the Discover action. The real app uses workspace data and no fictitious account avatar.
3. The browser tests covered cost calculation, local pickup planning and persistence in the workspace time zone, photo upload, stock, sales, travel adjustments, invitations, authentication and access controls. Chrome automation used the project Playwright harness. The accessibility scan reported no violations of the selected axe rules across 12 views. No page exceptions appeared in the final captures. Manual assistive technology checks remain outstanding.

## Boundaries

The review covers offline Linux UI flows. Calendar, provider, Marketplace, extension and remote desktop paths received source review only. No external service, live browser session or deployment was exercised. The original macOS UI is unchanged.

No open P0, P1 or P2 visual findings in the tested views.

final result: passed
