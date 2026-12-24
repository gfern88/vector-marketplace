# Marketplace AI on Linux with Docker

Open the existing Marketplace AI dashboard directly in a web browser from the first Linux release. Keep Chromium inside Docker and use noVNC only for Facebook sign-in, verification and manual interaction. Adapt sourcing, pickup and profit estimates for Australia.

## In scope

- Only administrators can create accounts or invite users. Keep public registration closed.
- Support hybrid AI access. Administrators configure shared providers and usage limits. Users can connect a personal provider and pay for their own usage.
- Keep automatic AI fallback off by default. Each user can enable it, choose a backup provider and set an AUD spending cap.
- Give each user a separate login and independent workspace with their own Facebook session, inventory, conversations, jobs, automation rules and financial settings.
- Preserve the dashboard, inventory, conversations and buying and selling controls in the [fork](https://github.com/gfern88/vector-marketplace), starting at `bf563f1`.
- Use AUD across entry, imports, valuations, offers, messages, exports and reports. Flag legacy CAD data for review before migration.
- Use only free, open location data across all Australian states and territories. Aim for nationwide suburb, locality and postcode search, accepting gaps in postcode coverage. Keep leading zeroes, distinguish duplicate names and flag postal-only codes that lack a pickup point.
- Support all Australian time zones, including external territories. Use named time zones for pickup times, daylight saving changes and local daily limits.
- Search Australian Marketplace locations and verify the active area and radius. Show road distance in kilometres.
- Combine recurring pickup availability with each user's connected calendars. Track the agreed place and time for buying and selling.
- Let each user choose read-only availability checks or automatic calendar management for confirmed pickups.
- Support petrol, diesel and electric vehicles for self-pickup. Let each user configure consumption and rates, switch individual costs on or off and include the chosen method in net profit, return on investment and maximum offers.
- Accept manually entered delivery costs in AUD, including Uber Parcel fees. Include them in profit, return and offer calculations.
- Split shared trip costs equally across the items collected, regardless of price or number of stops.

## Proposed workspace design

Set up the first administrator locally. Issue single-use invitations that expire and can be revoked. Create one workspace when the user activates their account. Test that an expired, revoked or reused invitation cannot create a workspace.

Let administrators manage account status and see service health. Keep private workspace contents and Facebook sessions accessible only to their owners through the app. On suspension, revoke active sessions, close noVNC and stop new jobs without deleting stored data.

Use a shared web dashboard and sign-in service. Determine the workspace from the signed-in user on the server. Check ownership on every request, including live updates, exports, backups and noVNC connections.

Give each workspace its own worker, SQLite storage, backups and private Chromium container with a persistent profile, virtual display, noVNC and native messaging host. The [existing bridge](Sources/ChromeBridge.swift) accepts one browser client at a time. A private socket per workspace preserves that rule while different users work in parallel.

Test two simultaneous users with overlapping item IDs. Verify that neither can open the other’s desktop, read data, restore a backup or trigger a job by changing a URL or replaying a link. Restart one workspace and confirm the other keeps running. Measure memory and CPU per active browser before sizing the host.

## Proposed AI controls

Show the active provider and who pays in each workspace. The [current app](Web/native.js) sends requests to one selected provider. Keep credentials on the server and exclude them from logs, workspace exports and browser responses.

Enforce shared limits on the server and track usage by workspace and provider. On a quota block, check the user's current fallback permission and reserve the maximum request cost against the remaining budget. Pause if permission is absent, the cost cannot be bounded or the request could exceed the cap.

Record the switch in Activity. Retry only the blocked AI request. Test concurrent requests at the cap, disabled fallback and a failed backup request. Verify that switching never repeats a Facebook message or publication.

## Proposed port and checks

1. **Prove the Linux browser connection.** Run a non-root, sandboxed Chromium on a virtual display with authenticated noVNC access. Keep raw VNC private. Port the [native messaging host](NativeHost/main.swift) to Linux and retain the [extension](Extension/background.js), origin checks and private Unix socket. Verify the handshake, disconnect, profile persistence and restart with a test page.
2. **Bring up the existing UI.** Split web generation from the macOS steps in [build.py](build.py). Serve the dashboard over an authenticated web connection. Add a Facebook control that opens the protected noVNC view on demand. Replace WebKit calls with a restricted Linux service for SQLite, backups, AI commands, images and routing. Persist the workspace and Chromium profile separately. Compare key screens, restore a backup and run the existing synthetic tests.
3. **Assign one worker per workspace.** The [worker](Web/native.js) runs on a page timer. Move scheduling, permission checks and state writes to a server worker. Close every dashboard and noVNC connection during a simulated search. Verify that authorised work continues, reopening the dashboard shows current progress and a second tab cannot start a duplicate worker. Pause browser actions during manual takeover or sign-in challenges. Save intent before each send or publication and hold uncertain outcomes for review. Test crashes and duplicate sessions.
4. **Verify Australian coverage.** Replace Canadian defaults and map data in [the template](Template.html) and [setup](Web/onboarding.js). Compare versioned locality and postcode imports against their sources. Test Darwin 0800, duplicate suburbs, remote islands, Eucla and Lord Howe daylight saving. Check local midnight on a UTC host.
5. **Validate a pickup from search to offer.** The [search URL](Web/sourcing.js) omits location and radius. Verify the visible Marketplace filters before trusting results. Replace MapKit with road routing. Hold unresolved routes or pickup details for review. Check a supervised find-only search before enabling any real outreach.

## Proposed Australian location search

Use [ABS suburbs and localities](https://geo.abs.gov.au/arcgis/rest/services/ASGS2026/SAL/MapServer/0/iteminfo) and [postal areas](https://www.abs.gov.au/statistics/standards/australian-statistical-geography-standard-asgs/edition-4-july-2026-june-2031/non-abs-structures/postal-areas) for approximate search suggestions. Record source versions and attribution. Allow manual entry when a postcode is missing. Never treat an area centre as a confirmed pickup address.

ABS postal areas omit PO boxes and specialist codes. Keep locality and postcode suggestions separate from pickup confirmation. If a match is missing or ambiguous, ask for a map pin and confirm the road route before allowing a distance-based offer. Measure unresolved locations by state and territory. Avoid claiming complete coverage.

Evaluate [OSRM](https://project-osrm.org/) with [OpenStreetMap data](https://www.openstreetmap.org/copyright) for self-hosted driving routes. Test an unknown postcode, a postal-only code and a destination without road access. Let users confirm a map pin before estimating travel costs.

## Proposed pickup scheduling

Start with weekly windows and exceptions in the user's time zone. Subtract busy intervals from connected calendars, existing pickups and travel buffers. Use only free/busy data for availability. If a connected calendar cannot be checked, flag the slot for review.

Default to read-only. With explicit permission, create confirmed pickup events on the user's chosen calendar, including travel buffers and reminders. Reschedule or cancel only events the app created for that workspace. Recheck permissions before every write, including retries.

Recheck availability before proposing or accepting a time. Replace the [fixed one-hour conflict check](Web/sourcing.js#L152) with actual time overlaps including travel. Preserve the existing requirement for conversation evidence that both parties agreed on price, time and place.

Test two overlapping calendars, a last-minute change, a disconnected account and a pickup that fits only without the return drive.

Verify that read-only mode makes no writes, a retry creates no duplicate event and switching back to read-only stops queued changes. Leave unrelated events untouched.

## Proposed transport costs

Save transport profiles per user. Let the user compare available methods and select one per deal. For personal vehicles, use the outbound and return road distances. The examples below use 50 km and illustrative prices.

| Method | Calculation | Example cost |
| --- | --- | --- |
| Petrol | 50 km × 8 L/100 km × A$2/L | A$8.00 |
| Diesel | 50 km × 6 L/100 km × A$1.90/L | A$5.70 |
| EV | 50 km × 18 kWh/100 km × A$0.30/kWh | A$2.70 |
| Manual delivery | Fee entered once for the shipment | A$20.00 |

Keep separate rates for petrol, diesel, home charging and public charging. For self-pickup, add enabled costs for wear per kilometre, time per hour, parking and tolls. For delivery, use the user's share of the delivery fee and any separately priced handover time. Omit personal driving costs and reserve handover windows instead of round-trip travel time.

Label estimates, quotes and actual charges separately. A missing fee stays unknown. Hold automated offers if costs cannot be bounded. Recording a quote does not book a courier.

Use one calculation for [sourcing and offer checks](Web/sourcing.js), inventory and reports. Replace the existing hard-coded minimum of 15 with explicit non-transport expenses. Recalculate when the method, route or price changes. Test that actual costs replace estimates and that a shared trip is counted only once across all items.

### Equal trip costs

For estimates, divide the planned trip cost by the number of expected items. On completion, replace those estimates with the actual trip cost divided by the number collected. Keep item-specific expenses separate. Recalculate profit and return for each affected item.

Allocate whole cents and distribute any leftover cents in stable item ID order. If nothing is collected, record the cost once as an unsuccessful trip expense.

| Test case | Expected allocation |
| --- | --- |
| A$30 trip, three items collected | A$10 each |
| A$30 trip, two of three collected | A$15 each for the two collected |
| A$10 trip, three items collected | A$3.34, A$3.33 and A$3.33 |

## Deferred

Revisit live courier integrations after the initial release. Before enabling [Uber Direct quotes](https://developer.uber.com/docs/deliveries/get-started), verify production access, private pickup eligibility and [Australian item restrictions](https://www.uber.com/au/en/blog/direct-courier-restrictions-and-guidelines/). Keep business and consumer pricing distinct.

## Release checks

Build from a clean checkout with Docker Compose. Run the existing synthetic suite alongside the new browser, workspace isolation, AI fallback, calendar and cost tests. Verify backup restoration and a restart with two active workspaces.

Test manual delivery without courier credentials or network calls to a courier. Switch from self-pickup to a manually entered A$20 fee. Verify that driving costs disappear and the fee counts once. Replace it with an A$22 final charge and verify that profit falls by A$2. Confirm that a blank fee stays unknown and an explicit zero means free delivery.

Start the supervised trial in find-and-review mode. Verify the Australian search location, travel cost and maximum offer against a known example. Keep real seller contact, publishing and calendar writes behind the user's permissions. Report any integrations verified only with simulated responses.
