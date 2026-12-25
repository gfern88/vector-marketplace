# Marketplace AI for Linux

For invitations, account authentication and per-user containers, see the [multi-user deployment](PLATFORM.md). This page covers the local preview for one workspace. You can open the dashboard, add inventory, reload saved data and view Chromium through noVNC. The preview includes a read-only companion status bridge. AI requests, listing publication, automated searches and messages are disabled.

Use synthetic data only. Use **Location & costs** for the [Australian directory and AUD deal calculator](PLATFORM.md#australian-workspace). Enter both driving legs manually in the single-user Compose preview. The optional OSRM service runs with the multi-user deployment. Some inherited controls remain disconnected. Keep real accounts and Mac backups out of this preview. The local gateway password protects one instance. It does not provide multi-user isolation.

## Run the Docker preview

Use a Linux x86-64 machine with Docker Engine and the Compose v2 plugin. The container needs Chromium-compatible user namespaces. Leave the Chromium sandbox enabled. The included Playwright seccomp profile permits the namespace operations it needs.

From the repository root, run the following command.

```sh
./scripts/linux-preview.sh
```

Choose a local password when prompted. Open [the local dashboard](http://127.0.0.1:3000) as **preview** with that password. Only the loopback gateway publishes a port. Use the exact address and port above. Do not expose this HTTP preview to other computers.

1. Open Inventory, choose Add inventory and paste sample rows. Confirm the preview and wait for the save indicator.
2. Reload and verify that the item remains.
3. Choose Open Facebook browser to view the empty Chromium desktop. This opens a separate view in the current tab. Leave Facebook disconnected during development.
4. Return to the dashboard using the browser Back button.

Stop the preview with `./scripts/linux-preview.sh down`. Named volumes retain the SQLite workspace and the separate Chromium session. The next launch prompts for a gateway password again. The API alone initialises the private socket directory. The browser mounts it read-only with volume copying disabled to preserve its permissions.

## Test locally

Use Node.js 24, npm, Python 3 and unzip. No native Apple tooling is needed for the Linux build.

```sh
npm ci --ignore-scripts
npm run build:linux
npm run typecheck:linux
npm run test:linux
npm test
python3 scripts/privacy_check.py
npx playwright install chromium
npm run test:dashboard
```

The last command starts the local API on port 3052 with fixture data under build. It skips the gateway test. Stop any preview on port 3000 before running the full Compose check.

```sh
./scripts/test-linux-compose.sh
```

This uses a disposable Compose project, generated test credentials and a synthetic extension with no website permissions. It checks the authenticated dashboard and noVNC display, recreates the stack, verifies the SQLite revision and asks Chromium to return the fixture page title through the installed native messaging host. It removes only the isolated test project and its volumes on exit.

## Implementation status

| Component | Status |
| --- | --- |
| Linux web generation, Fastify bridge, SQLite, revision checks, local backups and export | Integrated in the preview |
| Chromium, noVNC, private Unix socket and status handshake | Integrated and tested with synthetic data |
| Legacy backup preparation and durable job attempts | Standalone code with tests, pending integration |
| Invites, PostgreSQL and independent workspaces | Integrated in the separate [multi-user deployment](PLATFORM.md) |
| Unattended worker | Explicit find-only searches in the multi-user deployment, tested with synthetic listings |
| Australian location, time zone, local pickup and AUD travel costs | Integrated in both dashboards |
| Trip allocation, sale costs and corrections | Integrated for single-unit stock |
| Manual prompts, opt-in AI reviews, Google and Outlook availability and confirmed bookings | [Multi-user deployment only](PLATFORM.md#provider-setup) |
| Live Marketplace verification and recurring pickup scheduling | Pending |
| Live courier integrations | Deferred |

The [implementation brief](LINUX-DOCKER-PLAN.md) describes the target release. Preserve the Mac build and its existing tests while introducing server ownership of jobs.
