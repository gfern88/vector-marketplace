# Multi-user Linux preview

This is a development deployment for one trusted Linux host on a private network or VPN. Use test accounts and synthetic inventory. The original macOS build and [single-user preview](LINUX.md) remain separate. The dashboard supports inventory, a sandboxed Chromium desktop and a server-side queue for individual find-only searches. The search flow has been tested with simulated listings. Live Facebook behaviour remains unverified. AI, seller contact, publication and calendars remain disabled.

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

## Find-only searches

1. Open **Find listings** in a member workspace. Enter a query of up to 120 characters. Choose a delay from zero to 10,080 whole minutes. Tick the permission box for this search and select **Queue search**. The worker accepts one-off searches only. Duplicate active queries share one job.
2. The companion must have been explicitly connected in that workspace's Chromium popup. Without a connection the search stays queued and retries after 30 seconds. Use the disposable test below to exercise the flow without Facebook. **Search area and radius are unverified.** The worker uses Marketplace’s current filters. Results are for review only.
3. Opening **Open Facebook browser** pauses dispatch and waits for any current read to finish before granting desktop control. A detected login or verification challenge also pauses the queue. Close all desktop views and choose **Resume** in **Find listings** when ready. Closing the dashboard or signing out alone leaves authorised work scheduled. Choose **Pause** first to stop new reads or **Cancel** to discard a particular job. Cancelling a running read discards its result and cannot undo navigation already started.
4. Return to **Find listings** to check status and copy listing links. Each search stores up to 50 visible titles and canonical links. The panel shows active jobs and the 50 most recent finished jobs. Records remain in the workspace SQLite volume, separate from the dashboard document. Inventory exports and JSON backups exclude this queue.

One worker starts with each workspace API process. It acquires the workspace socket before recovering interrupted reads. SQLite serialises claims and persists the pause state. Before dispatch the worker checks the account, workspace and active desktop with the gateway over the private API network. Loss of the gateway defers new reads. An administrator stopping or suspending the workspace prevents new dispatch. Previously authorised queued work may continue on restart or resume. Only read-only searches are replayable. The Linux companion has no send or publish command.

## Isolation and operations

- PostgreSQL stores accounts, Argon2id password hashes, invitation and session digests, throttling records, workspace state and a lifecycle audit trail. Sessions expire after 12 hours. Cookies use HttpOnly, SameSite Strict and Secure over HTTPS. Rate limiting uses the immediate peer address, which may be shared behind a proxy.
- One gateway resolves the workspace UUID from the signed-in account. A dashboard header detects stale tabs. Desktop tickets last 30 seconds, are single use and require the matching session and origin. The gateway checks active desktop sessions periodically and closes them on logout or suspension.
- The provisioner accepts a restricted set of actions over a private Unix socket. It has no network interface beyond loopback. **Access to the Docker socket is equivalent to host administration.** Only this service mounts it. Protect the checkout, images, host and socket. Review browser egress rules before inviting anyone. Chromium can reach destinations accessible from its Docker network, including private services unless the host firewall restricts them.
- Each UUID gets its own Compose project with an API and Chromium, separate networks, a SQLite volume, a Chromium profile volume and a native-messaging socket volume. noVNC readiness requires a Chromium window. No workspace ports are published. The gateway joins each pair of networks. Host capacity and Docker's available address pools limit concurrency. There are no per-workspace resource quotas yet.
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
