# Multi-user Linux preview

This is a development deployment for one trusted Linux host on a private network or VPN. Use test accounts and synthetic inventory. The original macOS build and [single-user preview](LINUX.md) remain separate. The dashboard supports inventory, a sandboxed Chromium desktop and a server-side queue for individual find-only searches. The search flow has been tested with simulated listings. Live Facebook behaviour remains unverified. Members can opt in to AI listing reviews and confirmed pickup bookings under **AI & calendars**. Seller contact and publication remain disabled.

## Start the host

Use a local Docker Engine with the Compose plugin supporting `gw_priority` (2.33.1 or later), Bash, OpenSSL and Chromium-compatible user namespaces. Reserve loopback port 3100. Run as the same Docker operator each time, from this checkout. Use a dedicated machine or VM. The host and Docker administrators are trusted.

```sh
./scripts/platform.sh up
./scripts/platform.sh bootstrap admin@example.invalid
```

Replace the example email with the first administrator's email. Choose a password of at least 12 characters at the hidden prompt. The command also accepts a password on standard input. Bootstrap refuses a second administrator. Open [the account page](http://127.0.0.1:3100/account/) using the exact host shown. A remote developer can use SSH local forwarding of port 3100 to the same loopback port on the server.

For a shared private deployment, set `PUBLIC_ORIGIN` to the exact HTTPS origin before starting, for example `https://marketplace.example.internal`, with no trailing slash. Put a TLS reverse proxy on the host, restricted to your private network or VPN. Forward all paths to `127.0.0.1:3100`, preserve the incoming Host and Origin, support WebSocket upgrades and avoid logging desktop ticket URLs or request bodies. Use a dedicated origin. The gateway rejects other hosts and cross-origin mutations. TLS termination is external. Never publish database, browser, API or Docker ports.

The launcher generates a private database password at `$XDG_STATE_HOME/vector/<project>/database-password` (default state directory `~/.local/state`). Keep this file with your protected backups. Alternatively supply a stable, random URL-safe `VECTOR_DB_PASSWORD` from the first run. Changing the variable alone cannot rotate a previously initialised database password. The default project is `vector`. Use a unique `VECTOR_PROJECT` of up to 12 lowercase letters, numbers or hyphens, starting with a letter or number. Keep the same environment across operations. The default local socket is `/var/run/docker.sock`. A custom `VECTOR_DOCKER_SOCKET` must match your CLI's local daemon.

## Manage access

1. Sign in as administrator. Create an invitation for an email address and copy the link immediately. Deliver it privately. The app sends no email and does not verify mailbox ownership. Anyone who obtains an unused link can claim that account. Revoke exposed links.
2. Each link expires after 48 hours and can be used once. The recipient opens it in their own browser, sets a password and waits for the dashboard. Acceptance triggers provisioning. The link token is carried in a URL fragment and only its digest is stored in PostgreSQL.
3. Members can edit their own inventory, open their Chromium desktop and retry failed provisioning. Choose **Account** to see the signed-in identity. Administrators see account and workspace status. They have no application route into members' inventories or desktops.
4. **Stop** preserves the account and its sessions but closes access to the workspace until **Start**. **Suspend** revokes all sessions and stops the workspace. **Resume** starts it again and requires a fresh sign-in. **Archive** permanently disables the account, reserves its email and removes its containers and networks. Named volumes remain. There is no restore, purge or password-reset UI yet.
5. Use `./scripts/platform.sh down` to remove the gateway, workspace containers and control services while retaining data. Use `up` again to rebuild and reconcile enabled workspaces. Avoid running bare Compose teardown on the control project while member projects are active.

## Dashboard navigation

**Today** opens first. It shows one task at a time with other items underneath. Select a row to bring it into focus. Confirming an estimate acknowledges the current amounts without turning the estimate into an actual expense. Changing a price or trip reopens the review. **Inventory** contains the full item list, imports, photo editor and backup controls. **Sales** contains analytics and trip adjustments.

**Pickups** collects trip reviews and local pickup plans. For a single-unit item with an estimated driving cost, set a time in the saved workspace zone or choose **No pickup needed**. Review, edit or clear plans in Pickups. Local plans neither contact sellers nor write to an external calendar. Use **Manage pickup bookings** in a member workspace for the separate calendar flow.

On phones, open the **Workspace menu** for location preferences and account shortcuts. **Discover** and **Find listings** open the same find-only queue. **Facebook browser** opens the workspace desktop. **AI & calendars** opens connection settings. The local preview leaves automation off.

Status checks run independently for API connections, spending controls, CLI tools and calendars. If a check fails, use the retry control in that section. A last verified status is informational. Unverified connections are unavailable for new actions. Retrying a status check does not repeat a prompt or calendar write.

On narrow screens, switch between **Cards** and **Table**. Focus the table and use the arrow keys or swipe to see more columns. **Backup** offers a download to the current device or a backup on the host.

## Australian workspace

1. Open **Location & costs**. Search by locality, state or four-digit postcode and choose the matching result. Check the suggested time zone, enter a radius in kilometres and indicate whether you can collect purchases. **Save preferences** stores these settings and the current transport fields in your private workspace. The pickup setting describes the buyer. Confirm seller availability separately.
2. The [offline directory](packages/places/README.md) uses a pinned GeoNames extract. Coverage and time zone suggestions are approximate. Use **My locality is missing** for a manual area, enter a four-digit postcode and choose the time zone yourself. Known postal-only entries are unavailable for pickup. Manual areas have no coordinates.
3. Enter AUD values for one item, including non-travel expenses and your own limits. For petrol, diesel or EV, enter consumption per 100 km, energy price and both driving legs. Optional costs include wear, parking, tolls and time. For Uber Parcel or another courier, enter the fee as an estimate, quote or actual cost. No booking or quote request is sent.
4. **Calculate deal** splits travel costs across the specified item count. The first items receive any remaining cents. The first share is used for profit, return and the maximum offer. Unknown transport costs leave those values unknown. Use **Travel & profit** in inventory to save an allocation. The calculator never changes buying limits or sends offers.
5. Older unmarked Linux data requires confirmation that all amounts are already AUD. Confirmation backs up the snapshot and adds a currency marker. Cancel for an original download. Explicit foreign-currency data is blocked for review. There is no exchange-rate conversion.

## Sourcing and trip accounting

- From a completed **Find listings** result, choose **Calculate deal**. Enter your own prices and costs. To create a stock record, explicitly confirm acquisition and save the item. Verify the listing and seller separately.
- For stock with quantity one, open **Travel & profit**. Enter the item count and select the same number of inventory records after calculating. A shared trip splits the total in cents, giving remainder cents to the lowest item IDs first. Estimates inform the deal calculation. Sales with estimated travel show incomplete profit until an actual total is recorded.
- Before sale, save the actual delivery fee or actual pickup total to replace an estimate. If nothing was collected, **Record unsuccessful trip** records the actual cost once against that group and clears its item allocations. It does not remove stock records.
- After sale, use **Sales** to correct the actual total for the original group. The adjustment replaces only the travel component of each sale. If the group membership no longer matches its ledger, review it manually. Keep group membership and quantities unchanged after allocation. Multi-quantity rows do not have a trip editor.
- The standalone calculator is for comparing scenarios. Only explicit inventory saves persist a trip. Market searches remain find-only.

## Provider setup

The platform launcher creates a 32-byte connection key in the project state directory alongside the database password. Protect and back up `connection-key` separately from PostgreSQL. An operator may instead supply a stable 64-hex-digit `VECTOR_CONNECTION_KEY`. Losing it requires reconnecting providers. The gateway encrypts API credentials and calendar tokens with owner and provider context. They are outside inventory snapshots. Docker administrators remain trusted. Do not log request bodies, OAuth callback query strings or authorization headers at the reverse proxy.

### OpenAI and Anthropic

Administrators open **Connections** on the account page to configure a shared provider. Members use **AI & calendars** for personal providers. Supply a model identifier supported by the account and an explicit daily request cap. For OpenAI-compatible services choose Responses or Chat Completions. Anthropic-compatible services use Messages. Enter the API base including its version, for example `https://provider.example/v1`. Each billing source has one connection per provider family. Replacing one changes where future prompts and enabled listing reviews go. Only use endpoints you trust with this data.

**Test connection** and **Fetch models** request the base URL's `/models` endpoint without running inference. The second action fills the model picker. Enter an ID manually if a service lacks this endpoint. A model list confirms access to the catalog only. Save, then use **Try a prompt** to check actual generation and billing. On the same endpoint you can leave the key blank to reuse the encrypted credential. Changing the endpoint requires a fresh key or an explicit selection of keyless access.

The gateway accepts public HTTPS endpoints, pins the resolved address for each request and rejects redirects. For a trusted private service, the host operator can set `VECTOR_AI_LOCAL_BASES` to a comma-separated list of exact bases without trailing slashes before starting the platform. This grants all members access to those bases. Use only dedicated model servers. An approved HTTP endpoint carries prompts and credentials in clear text. Prefer HTTPS. Docker loopback refers to the gateway container.

Shared caps cover all members together. Each personal cap belongs to its owner. Attempts are reserved before dispatch, reset at UTC midnight and include failed requests. Removing and re-adding a connection does not reset usage. The request limits operate alongside the following monetary controls.

#### Automated listing reviews

1. Enter a maximum request cost in AUD for each API model used for automation. The gateway accepts up to 16,000 input bytes and requests at most 1,024 output tokens. Allow for the provider’s current billing terms, currency conversion and tax. Leave this field empty if you cannot bound the cost. Automatic calls without a bound are blocked.
2. For a shared API, the administrator must also save a shared daily AUD cap. Once configured it applies across members, providers and manual shared API prompts. Zero stops shared API spending. Personal manual prompts and CLI requests are outside these AUD reservations.
3. A member enables automatic review, chooses a primary API and payer, and sets a personal daily review limit. Shared requests must fit both the workspace and shared budgets. An optional, distinct backup may be used once for a quota block. A timeout, invalid credential, missing bound or insufficient budget stops the review. Automatic reviews do not invoke the CLIs.
4. Under **Find listings**, explicitly select AI review for that search. The worker sends a fixed instruction with up to ten listing titles, which may include seller-entered information. It does not attach the search query, listing URLs, cookies, conversation history or inventory. A second opt-in adds visible card text, prices, similar asking prices and up to three available thumbnail images to a review. Select a vision-capable model and adjust the per-request cost bound for image inputs before enabling it. Scheduled reviews use the same limits and opt-in for each run. The review appears under the completed search. Treat it as unverified advice.
5. Check **Recent AI activity** for reservations, fallback and failures. Each dispatched attempt reserves the full configured amount, even if it fails. The gateway keeps an operation record and the result in PostgreSQL, and the worker stores the review with the search. A lost acknowledgement is held for review. It never automatically repeats a search or a provider charge.

**The AUD limit caps configured reservations.** It cannot guarantee the external invoice if a model’s configured bound is too low or pricing changes. Set provider-side billing controls as well.

### Codex and Claude Code

Each workspace has a separate runner, an outbound network and a persistent CLI home. No inventory, browser session, Docker socket or shared provider credentials are mounted there. Open **AI & calendars → Codex & Claude** in a running member workspace.

- **Connect Codex** starts the installed Codex CLI. Use the one-time code only if you initiated this login. Open ChatGPT in the new tab, complete device sign-in, then return to see the status. Cancel or start over if the code expires.
- **Connect Claude Code** verifies a personal Anthropic API key against the official model catalog, stores it encrypted and passes it only to the isolated Claude Code process. This connection uses Anthropic API billing independently of saved API providers and the review budget. Disconnect it to remove the key. Existing terminal sessions remain supported.
- The host operator can still start the provider’s own interactive CLI login for the running member. Replace the example address with the member’s email and choose the relevant command.

```sh
./scripts/platform.sh cli-login member@example.invalid codex
./scripts/platform.sh cli-login member@example.invalid claude
```

The member completes the provider login privately. No password, OAuth code or subscription token belongs in chat. Reload **AI & calendars** to see status or sign out. Prompts run one at a time per workspace with standard input and fixed CLI arguments. CLI billing and usage limits are controlled by the signed-in provider. Archive retains the session volume. Sign out before retiring the workspace.

### Google Calendar and Microsoft Outlook

Register each provider as a web application and use the exact HTTPS origin from `PUBLIC_ORIGIN`. Configure the gateway environment before `./scripts/platform.sh up`. Keep the same settings for later rebuilds.

| Provider | Operator environment | Redirect path | Delegated access |
| --- | --- | --- | --- |
| Google | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `/account/google.html` | [Calendar free/busy](https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query) |
| Microsoft | `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, optional `MICROSOFT_TENANT_ID` (defaults to `common`) | `/account/microsoft.html` | [Calendars.ReadBasic](https://learn.microsoft.com/en-us/graph/api/calendar-list-calendarview?view=graph-rest-1.0), offline_access |

Enable the Google Calendar API and configure the OAuth consent screen. Select supported Microsoft account types to match the tenant setting. Members connect each calendar from their own signed-in browser. OAuth requests use one-time state, a ten-minute expiry and PKCE. Disconnect removes the local authorization. Revoke any remaining grant in the provider account separately.

Save a workspace time zone under **Location & costs**. Enter the proposed pickup start and end in that zone plus outbound and return minutes. Ambiguous or skipped daylight-saving times require another selection. The server checks the buffered interval on all connected primary calendars. A busy period, incomplete response or provider failure prevents a free result. Google supplies busy periods. Outlook is queried for cancellation and availability fields only. No event details are stored. This is a point-in-time check.

#### Confirmed pickup bookings

Read-only connections cannot book events. Choose **Enable booking** on one connected calendar and complete a separate consent flow for [Google Calendar event access](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert) or [Microsoft Calendars.ReadWrite](https://learn.microsoft.com/en-us/graph/api/user-post-events?view=graph-rest-1.0). Disabling booking blocks future application writes and invalidates pending upgrades. Revoke the broader provider grant separately if needed.

Enter the agreed AUD price, location, time, both travel buffers, reminder and a conversation reference. Verify that both parties agreed before confirming. The application records your confirmation without reading the conversation. It checks connected calendars and existing local bookings again before creating or moving an event. Price and conversation reference stay out of the event. The event covers the complete buffered window, so reminders are relative to departure.

Only the member’s own application-created events can be moved or cancelled. Choose a new buffered window that does not overlap the original. A provider error after dispatch leaves the booking in **review**. Inspect the actual provider calendar before doing anything further. There is no automatic replay or reconciliation of uncertain writes. Bookings do not invite or message sellers. Recurring availability rules and automatic negotiation remain outside this phase.

## Optional driving routes

Manual kilometres work without a routing server. For self-hosted routing, obtain a current [Australian OpenStreetMap extract](https://download.geofabrik.de/australia-oceania/australia.html) and choose a new directory on a host with space and memory for the graph. Use public map data only. The preparation script makes the generated graph readable by the unprivileged routing service.

```sh
export VECTOR_OSRM_DATA="$PWD/build/osrm"
mkdir -p build
./scripts/prepare-routing.sh /path/to/australia-latest.osm.pbf "$VECTOR_OSRM_DATA"
export COMPOSE_PROFILES=routing VECTOR_OSRM_URL=http://osrm:5000
./scripts/platform.sh up
```

Keep these exports for subsequent operations including shutdown. Prepare updates in a fresh directory and switch the data path when restarting. The optional [OSRM](https://github.com/Project-OSRM/osrm-backend) container reads the graph without publishing a host port. Alternatively set only `VECTOR_OSRM_URL` to a trusted OSRM server reachable by the gateway. The configured server receives locality coordinates for both legs. [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright).

Select a destination to estimate both driving legs between locality centres. Check the actual pickup address and route independently. Missing or identical map points, a failed route or an unavailable server require manual distances. Clear the destination to enter kilometres.

## Find-only searches

For the offline Chromium fixture and the later operator-led live check, see [Supervised validation](SUPERVISED.md).

1. Save an area in **Location & costs** and set matching filters in Marketplace via noVNC. Open **Find listings** in a member workspace. Enter a query of up to 120 characters. Choose a delay from zero to 10,080 whole minutes. Tick the permission box for this search and select **Queue search**. You can also specify a future start on the device clock. Repeat intervals are elapsed hours, from hourly to weekly. Recurring searches require separate confirmation. The schedule holds the original area and AI opt-in. Stop or remove it from **Saved searches** and recreate it to change those settings. Pausing stops future dispatch but cannot undo a review already sent. Duplicate active queries share one job. On restart, at most one missed run is queued per schedule.
2. The companion must have been explicitly connected in that workspace's Chromium popup. Without a connection the search stays queued and retries after 30 seconds. Use the disposable test below to exercise the flow without Facebook. Each job retains its original area and radius. The companion checks for a visible control with the requested locality, state or postcode, and kilometre radius. A missing or mismatched control pauses the queue. Adjust the filters manually and resume. This check cannot guarantee that individual listings fall inside the radius. Results are for review only.
3. Opening **Open Facebook browser** pauses dispatch and waits for any current read to finish before granting desktop control. A detected login or verification challenge also pauses the queue. Close all desktop views and choose **Resume** in **Find listings** when ready. Closing the dashboard or signing out alone leaves authorised work scheduled. Choose **Pause** first to stop new reads or **Cancel** to discard a particular job. Cancelling a running read discards its result and cannot undo navigation already started.
4. Return to **Find listings** to check status and copy listing links. Each search stores up to 50 visible listing cards, asking prices where available and canonical links. The panel shows active jobs and the 50 most recent finished jobs. Records remain in the workspace SQLite volume, separate from the dashboard document. Inventory exports and JSON backups exclude this queue.

One worker starts with each workspace API process. It acquires the workspace socket before recovering interrupted reads. SQLite serialises claims and persists the pause state. Before dispatch the worker checks the account, workspace and active desktop with the gateway over the private API network. Loss of the gateway defers new reads. An administrator stopping or suspending the workspace prevents new dispatch. Previously authorised queued work may continue on restart or resume. Only read-only searches are replayable. The Linux companion has no send or publish command.

### Mobile notifications

Open **AI & calendars → Notifications** over HTTPS on each desired device. On iPhone add the site to the Home Screen and launch it there first. Enable notifications and use **Send test**. The browser registers its own push subscription. Alerts are opt-in, display counts only, and open Discover when tapped. Delivery is best effort. The worker compares listing IDs across searches, notifying for previously unseen listings and decreases from the last recorded price. Disable alerts before giving a device to another user. Restored systems require fresh subscriptions.

### Deal analysis

Choose **Analyse deal** on a result to compare local asking prices, add the actual description and condition and optionally select up to three photos. Choose the provider and billing source before sending. The app resizes photos and re-encodes them as JPEG. Photos do not enter the saved search history. Use **Calculate deal** for travel and actual costs. Manual AI calls use the selected connection's prompt limits.

Comparables use other listings observed for the same query and area over 30 days. The five closest title matches are candidates. Two or more produce a median asking price. These are not sold prices. Verify model, condition, completeness and actual demand before relying on any resale estimate. The companion reads visible cards only and cannot guarantee access to full descriptions or cross-origin photos.

## Isolation and operations

The gateway allows 15 seconds for headers and 120 seconds to receive a request. Account pages allow only same-origin scripts, styles and connections. Inventory and noVNC retain their inline code. The gateway blocks framing, object embeds and changes to the document base, and denies camera, microphone and geolocation access. The inventory bridge checks the session, workspace identity and running state before parsing uploads and again before dispatch.

At the reverse proxy, keep the original Host and Origin, allow WebSocket upgrades and avoid buffering large anonymous uploads to disk. Limit concurrent requests and body size there as well. The largest bridge request is 64 MiB plus 1 KiB of JSON overhead. Test large restores on the intended VPN before rollout. Request timeouts apply to receipt of HTTP requests, not the lifetime of an upgraded desktop connection.

- PostgreSQL stores accounts, Argon2id password hashes, invitation and session digests, throttling records, workspace state and a lifecycle audit trail. Sessions expire after 12 hours. Cookies use HttpOnly, SameSite Strict and Secure over HTTPS. Rate limiting uses the immediate peer address, which may be shared behind a proxy.
- One gateway resolves the workspace UUID from the signed-in account. A dashboard header detects stale tabs. Desktop tickets last 30 seconds, are single use and require the matching session and origin. The gateway checks active desktop sessions periodically and closes them on logout or suspension.
- The provisioner accepts a restricted set of actions over a private Unix socket. It has no network interface beyond loopback. **Access to the Docker socket is equivalent to host administration.** Only this service mounts it. Protect the checkout, images, host and socket. Review browser egress rules before inviting anyone. Chromium can reach destinations accessible from its Docker network, including private services unless the host firewall restricts them.
- Each UUID gets its own Compose project with an API, Chromium and a CLI runner, separate networks, a SQLite volume, a Chromium profile volume, a CLI session volume and a native-messaging socket volume. noVNC readiness requires a Chromium window. No workspace ports are published. The gateway joins each pair of networks. Host capacity and Docker's available address pools limit concurrency. There are no per-workspace resource quotas yet.
- If provisioning fails, check Docker capacity, networks, image availability, Chromium namespace permissions and host security logs before retrying. Keep the Chromium sandbox and host security policy enabled. A successful local test does not establish reliability against Facebook.

## Verification

Use the [Linux development prerequisites](LINUX.md#test-locally). Set `VECTOR_TEST_DATABASE_URL` to a disposable PostgreSQL database with schema creation rights for the auth and lifecycle suites. The tests create and drop random schemas. Without that variable those cases skip.

```sh
npm run build:linux
npm run typecheck:linux
npm run test:linux
npm test
./scripts/test-platform.sh
```

The last command requires Docker, an unused port 3100 and a Playwright browser. It creates a randomly named project, bootstraps a synthetic admin, runs account and two-user tests, then removes its containers and test volumes. It exercises separate inventories, single-use invitations, private noVNC access, session revocation and persistence after resume. A synthetic socket client answers a search after every dashboard has navigated away. Separate extension tests simulate tab navigation, titles, links and sign-in challenges. It never requires a Facebook login.


For an optional end-to-end routing test, use the tiny synthetic road graph below in a disposable test environment. Never use this graph for actual travel.

```sh
mkdir -p build
./scripts/prepare-routing.sh Tests/fixtures/routing.osm build/test-roads
VECTOR_OSRM_DATA="$PWD/build/test-roads" COMPOSE_PROFILES=routing \
  VECTOR_OSRM_URL=http://osrm:5000 VECTOR_ROUTE_FIXTURE=yes ./scripts/test-platform.sh
```

## Disaster recovery

Follow the [cold backup and fresh-project recovery runbook](RECOVERY.md) for encrypted platform backups, key escrow, verification and restore drills.
