# Supervised find-only validation

## Offline check

After installing the development dependencies and Playwright Chromium, run `node --test Tests/integration/offline-search-browser.test.cjs`. Set `VECTOR_CHROME_CHANNEL=chrome` to use an installed Chrome instead. The test executes the Linux companion search code in an isolated browser with synthetic pages, intercepted requests and a simulated extension bridge. It checks the matching filter, a mismatched radius, sign-in and disconnect behaviour. Run `./scripts/test-platform.sh` separately for the disposable Docker workspaces, native socket fixture, worker and noVNC checks.

## Later live observation

Use one authorised member workspace. Nothing in the recorder starts a search, controls Chromium or connects to Facebook. Keep credentials, screenshots, addresses, listing URLs and account details out of the report.

1. In **Location & costs**, confirm the intended locality and radius. In the workspace’s noVNC browser, personally complete sign-in and any verification. Connect the companion and verify the Marketplace filters match. Close the desktop before resuming the worker.
2. Open **Find listings**. Inspect any existing jobs before resuming. Select find-only permission for a single authorised query. Leave AI review off for this check. Do not publish listings or contact sellers.
3. Queue the search once. Observe the job state. If it pauses, take manual control to resolve the specific issue. Stop if the area, permission or verification state is unclear. Do not bypass a challenge or repeat a job whose outcome is uncertain.
4. Review the result cards against the visible search if available. Reopen the desktop to confirm manual takeover pauses the queue. Leave the queue paused after the check.
5. Run `node scripts/supervised-find-only.mjs --run --output /path/to/new-report.json` in a private terminal. Answer with `y`, `n` or `skip`. The file must be new. The recorder stores categorical observations and a timestamp with owner-only permissions. Review it before sharing.

A failed search or a skipped check is not a pass. The report records the operator’s observations and cannot establish ongoing live reliability.
