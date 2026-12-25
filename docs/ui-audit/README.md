# Marketplace AI · Linux UI and UX review

[Phase 8 changes and verification](phase-8/README.md)

25 December 2026 · linux-docker · Private Linux host · Admin and invited member

**Recommendation — resolve the competing workflows before a member pilot.** A member can import an item, account for delivery and see the right profit. Finding the right place to start is harder. The same workspace offers two search paths, two connection screens and separate pickup and booking experiences. The older screens suggest capabilities the Linux workspace does not provide.

![Inventory dashboard with the Linux action bar and inherited navigation](screens/11-stock.png)

## Scope and method

The goal was to get a new member from invitation to a correctly costed sale, then find the controls for search, spending and pickup coordination. For administrators the goal was to invite a member, understand workspace state and recover from failures. Accessibility target for subsequent work is WCAG 2.2 AA.

- Captured 40 current screenshots in Chrome through the project's Playwright environment, using English (Australia), Perth time, 1366 × 850 and 390 × 844 CSS pixels. Also measured the integrations page at 320 px. Screens show synthetic accounts and stock. Follow the links below for original PNGs.
- Used the local gateway, temporary PostgreSQL, a simulated provisioner and a local SQLite workspace API. A test route forwarded dashboard bridge requests to that API. Search status, CLI availability and selected failures were simulated. The repeated member and failed workspace rows are fixture states.
- Checked keyboard dismissal and focus return, document and inner scroll dimensions, save and reload, and error recovery. Ran axe-core 4.10.3 on selected states with WCAG A and AA rule tags. The evidence below distinguishes observed behaviour from likely risks.

## Workflow walkthrough

| Step | Evidence | What worked and where the flow breaks |
|---|---|---|
| 1. Enter the workspace | [Sign in](screens/01-login.png) · [Accept invite](screens/02-invite.png) | Clear primary action and password length guidance. The invitation asks for a password without showing the intended account, making a wrong-link mistake harder to notice. |
| 2. Manage access | [Admin](screens/03-admin.png) · [Phone](screens/04-admin-phone.png) | Member state and actions share a row. On mobile, inviting someone comes after the people list. Retry, Stop, Suspend and Archive appear side by side without explaining their different effects. |
| 3. Recover access | [Provisioning failure](screens/21-recovery.png) · [Service error](screens/40-error.png) | Retry works when service returns. A failed workspace still shows a spinner and “Getting things ready”. Give a terminal failure a distinct heading and escalation route. |
| 4. Orient a new member | [Empty inventory](screens/05-empty.png) · [Phone](screens/06-empty-phone.png) | The empty state points to adding a list. The first screen devotes prominent space to paused automation before the user has added stock or chosen a locality. |
| 5. Set locality and cost assumptions | [Perth](screens/08-location.png) · [Phone](screens/09-location-phone.png) | Good postcode and time zone pairing. Saving preferences and calculating a deal share a long dialog. The phone places Save preferences near the bottom of the first viewport. |
| 6. Find listings | [Find only](screens/07-search.png) · [Discover](screens/22-discover.png) · [Buying](screens/23-buying.png) · [Buying settings](screens/37-settings.png) | Find listings has separate authorisation and AI consent. The older path shows sample searches and spending limits, including a $2,000 budget. Those values were never entered by this member. Queue search is visible before location setup. |
| 7. Add stock | [Import preview](screens/10-import.png) · [Card](screens/11-stock.png) · [Phone](screens/12-stock-phone.png) | CSV preview and the one-item confirmation make import deliberate. The preview rows start below the fold. On mobile even the first saved card needs scrolling. |
| 8. Review and edit stock | [Table](screens/35-table.png) · [Scrolled](screens/36-table-scroll.png) · [Editor](screens/14-editor.png) · [Attention](screens/28-attention.png) | Attention surfaces a missing photo. The phone table initially reveals only the first columns. A separate fixed command bar competes for space. |
| 9. Cost a trip and sell | [Travel calculation](screens/13-profit.png) · [Sale](screens/15-sale.png) · [Analytics](screens/16-analytics.png) · [Phone](screens/17-analytics-phone.png) | The A$80 sale less A$40 purchase and A$22 delivery correctly shows A$18 realised profit. The trip correction control is separate from the source item. Name the affected items and preview the profit change before updating. |
| 10. Check activity | [Selling](screens/24-selling.png) · [Activity](screens/25-activity.png) · [Pickups](screens/26-pickups.png) | Empty states are legible. Selling offers sync and import, Activity offers Stop current work, and Pickups offers Back. None clearly leads to the corresponding Linux queue or booking form. |
| 11. Manage connections | [Legacy connections](screens/27-connections.png) · [Personal](screens/30-accounts.png) · [Phone](screens/31-accounts-phone.png) · [Admin](screens/39-shared.png) | Personal and shared forms explain who pays. Legacy Connections tells the user to install a companion in Chrome. This conflicts with the container browser workflow. |
| 12. Control AI use | [Review budget](screens/33-budget.png) · [CLI and prompt](screens/32-automation.png) | Opt-in, payer, backup, daily reservation and activity are visible together. Manual prompts live further down. The UTC reset would be easier to understand alongside the user's next local reset time. |
| 13. Plan a pickup | [Availability](screens/34-check.png) · [Booking](screens/38-booking.png) | Availability and write access are clearly distinguished. Times and buffers appear twice. The disconnected form asks for extensive details before the user can book. |
| 14. Handle incomplete setup | [Partial load](screens/18-connections.png) · [Phone](screens/19-connections-phone.png) · [Booking after error](screens/20-calendar.png) | The broad error omits which services failed. The booking action looks enabled in the failure state. No booking was submitted. |
| 15. Preserve data | [Backup](screens/29-backup.png) | The screen explains backup contents. “Open data folder” and “Saved locally” do not clarify which machine owns the data. Explain host storage and distinguish a browser download from a server-side backup. |

## Highest-priority changes

P1 blocks a reliable member pilot. P2 improves completion and recovery before broader use. P3 covers polish. No live data loss or unintended external action was observed.

### P1 · Give each task one authoritative destination

**Steps 4–6 and 10–13.** A first-time member can reasonably choose Discover instead of Find listings, or Connections instead of AI & calendars. The inherited settings even suggest seller contact. The current bridge restricts actions, but the visible options invite mistakes.

- Keep the existing visual style and inventory editor. Route Discover to the Linux search queue, Connections to the account integration page and Pickups to confirmed bookings. Put the noVNC action beside search status. Hide unavailable publishing, messaging, native installation and local-folder actions.
- Replace sample limits with an explicit unconfigured state. Show the saved locality, radius and pickup setting before a search. Offer a direct setup link when details are missing.
- **Acceptance test** — a fresh member sees no invented budget, can reach each task through either navigation path, and encounters no action requiring a native Mac application.

### P1 · Make unavailable operations unmistakable

**Steps 3 and 11–14.** A failure to load connection settings left a bright Book pickup button. With settings loaded and no connected calendar, the equivalent action was dimmed. This is a presentation and recovery finding. It does not establish that an unauthorised write was possible.

![Unavailable settings with an active-looking booking action](screens/20-calendar.png)
![Loaded settings with unavailable booking action](screens/38-booking.png)

- Disable submit actions in the initial markup. Enable each after its own status and permissions resolve. Render an inline reason, retry action and last verified state for that service. Keep unfinished inputs during retries.
- **Acceptance test** — simulate a timeout separately for AI, CLI and calendar status. Unaffected sections remain usable, unavailable actions cannot submit, and the member can retry the failed section without reloading others.

### P1 · Put the member's work in the first phone viewport

**Steps 4 and 7–9.** At 390 × 844 the header, navigation grid, decorative AI graphic and two paused panels push stock off-screen. The table has 816 px of content in a 346 px scroll area. The document itself fits the viewport, so a page-width-only test misses the issue.

![Phone inventory before scrolling](screens/12-stock-phone.png)
![Table after vertical scrolling](screens/36-table-scroll.png)

- Collapse secondary navigation and the paused panels on phones. Put the section title, Add inventory and first item or empty state above the fold. Prefer cards with a detail sheet. Preserve table access with a sticky item column and an explicit horizontal scroll cue.
- **Acceptance test** — verify 320, 390 and 430 px widths, increased text size and keyboard navigation. The first item is identifiable without scrolling at 390 × 844, every column remains reachable and the fixed command bar never covers a focused control.

## P2 and P3 backlog

| Priority | Owner | Change | Completion check |
|---|---|---|---|
| P2 | Account UI | Show masked invite destination after verification. Separate access changes from runtime controls. Explain retained data before archive. | A phone user can invite without traversing every member and can distinguish Stop from Suspend. |
| P2 | Dashboard | Replace the disconnected desktop automation indicators with the actual queue state. | Manual takeover, missing location and an empty queue each show one reason and one next step. |
| P2 | Integrations | Split the 4,783 px mobile page into linked AI, spending and calendar sections. Keep payer, estimated reservation, local reset time and the UTC basis together. | Members can locate their limit without scrolling through credential forms. Admins can see which cap is shared. |
| P2 | Calendar | Carry the checked time and buffers into a booking draft. Display the saved time zone and invalidate stale availability after edits. | A changed slot requires a fresh check and agreed details still require explicit confirmation. |
| P2 | Inventory | Show AUD consistently, distinguish server saves from downloads and preview trip adjustments. | A user can reconcile purchase, travel and net profit from the item and the sale. |
| P3 | Design system | Reuse the account page's headings, spacing and action hierarchy in the older dashboard. Replace decorative motion during idle states with a compact status. | Primary actions remain visually distinct across both shells and reduced-motion settings are respected. |

## Accessibility and verification gaps

- **Confirmed** — axe reported a missing document language on dashboard inventory at both widths. Set the Linux document language to en-AU and assert it on the built HTML. Login, admin, the two open dialogs and integrations returned no other violations in the selected rules. Modal scans cover the active dialog.
- **Confirmed** — Escape closed Find listings and returned focus to its opener. The service-error retry returned to the admin page. The integrations document fit a 320 px viewport, although that does not establish that every inner control reflows.
- **Manual follow-up** — check screen reader names for repeated Settings buttons and admin actions, announcement of asynchronous changes, focus after navigation and validation, touch target spacing, colour contrast in disabled states, 200% zoom, reduced motion and long translated strings. Automated checks do not certify conformance.
- **Deferred** — no live Facebook session, Marketplace search, provider authentication, paid prompt, calendar write, seller message or remote browser handoff was exercised. The desktop stream, touch keyboard, reconnect flow, real errors and actual account permissions still need supervised validation. No usability study with representative members was conducted.

## Suggested implementation order

1. Resolve competing destinations and unavailable actions. Add negative tests for a fresh account and partial status failures.
2. Simplify the mobile shell and table. Fix document language and add keyboard and viewport assertions to the build.
3. Improve invitation safety, booking continuity, billing explanations and storage wording. Repeat the synthetic workflow with a second reviewer.
4. Run provider and supervised find-only Marketplace checks last, after the offline acceptance criteria pass.
