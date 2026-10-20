# Keep the service worker alive during a run

**Date:** 2026-10-20
**Status:** accepted
**Author:** collaborative

## Context

After [Slower polling and backoff on HTTP 429](2026-10-20-inventory-rate-limit-backoff.md) a
run froze on "Amazon is limiting how fast requests can be sent (HTTP 429 on
list-report-download-workflows); waiting 30 s…".

Chrome stops an MV3 service worker after about 30 s without extension events or extension API
calls; a pending `setTimeout` doesn't count. The 3 s polling used to keep it busy; the new
waits (30 s to 5 minutes after a 429, 30 s between checks, the 30 s final-pass delay) are long
enough for Chrome to stop the worker mid-wait. The run then dies silently, while its `run`
record in session storage still says `running`: the log never moves, Cancel does nothing, and
a new export is refused as "already in progress".

## Decision

- **Heartbeat.** While a run (inventory or agreements) is going, the worker calls
  `chrome.runtime.getPlatformInfo()` every 20 s. Each extension API call resets Chrome's idle
  timer (Chrome 110+; the manifest requires 116), so the worker stays up for the whole run.
- **Clean up a dead run.** A worker that starts and finds a `running`/`zipping` run it isn't
  running itself marks it `error`: "The extension's background stopped in the middle of the
  run…". Messages wait for this check first, so Cancel, Dismiss and a new Export work after
  a crash or an extension reload.

## Alternatives Considered

- **Keep waits under 30 s.** Fragile, and the 429 backoff needs longer waits.
- **`chrome.alarms`.** Minimum period is 30 s and would need the run rebuilt as a resumable
  state machine; much larger change.
- **Open a port from the export tab.** Ports stopped extending the lifetime in Chrome 110+
  unless messages flow; the heartbeat is simpler and also covers agreement runs.

## Consequences

- A run interrupted anyway (browser closed, extension reloaded) is reported as stopped, not
  resumed; the log's "Weeks to export again" isn't written in that case.
