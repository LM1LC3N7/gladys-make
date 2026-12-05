# TODO

## Before announcing

- [ ] Test with a real paid Make account: a token with scenarios:read and scenarios:run, the
      button (names, inactive scenario, wrong zone), a run with and without inputs, "wait" on a
      short and on a long scenario, a scenario in error (the error name in the status, the text in
      the output), an inactive scenario (which 4xx? which code?), a deleted one (404?).
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Add the `gladys-assistant-integration` topic to publish in the store (after the first
      release: the store validator needs the GHCR image).
- [ ] Store field left out of the manifest: `keywords` (Make, Integromat, scenario, automation,
      automatisation, no-code).

## To confirm

- [ ] What the run endpoint answers for an inactive scenario, a scenario of another team, a token
      without `scenarios:run`, a free plan (400? 403? which IM codes?). All are counted for now.
- [ ] Whether Make sends `Retry-After` with its 429 (the module handles both).
- [ ] The format of `executionId` (a hex string in the examples; the module keeps letters, digits
      and `-`, 100 at most, else gives an empty id and follows nothing).
- [ ] Whether the 403 of a plan without API access has its own code (to say "paid plan needed").

## Ideas

- Events from Make to Gladys (a Make HTTP module calling a Gladys Plus webhook), with a loop guard
  like gladys-zapier.
- The Celonis zones (`eu1.make.celonis.com`, `us1.make.celonis.com`).
- A cap per scenario; the follow-up kept in /data across a restart.

## Decisions

- **Logo (2026-12-05)**: allowed. make.com/en/press, make.com/brand-guidelines.pdf and make.com/make-logo-kit.zip: third parties may use the logo on non-brand backgrounds in black or white; the black RGB SVG is used unchanged on a white card.
- **Version 0.1.0** set once by hand when leaving the template (package, lock file, manifest,
  image tag `ghcr.io/lm1lc3n7/gladys-make:0.1.0`); the User-Agent reads package.json; the Release
  workflow owns the version from now on.
- **`type: "provider"`, `gladys_version: ">=5.1.0"`, worldwide**, category `services`: a scene
  action and a button, no device. SDK ^0.16.1, the latest on 2026-12-02.
- **Reference**: the public Make API documentation only (OpenAPI of "Scenarios" and "Scenarios /
  Logs", read on 2026-12-04); no library. Checked before coding: `GET /api/v2/users/me` without a
  token answers 401 `IM015` in eu1, eu2, us1, us2 (the API is alive). Structure taken from
  gladys-zapier (approved), the spare budget from gladys-sendgrid.
- **Three scenario slots**, ids typed in the configuration; a scene picks a slot, never an id.
  `Authorization: Token <token>`, zone chosen in a list (eu1, eu2, us1, us2).
- **Run not responsive** (`responsive: false`): Make answers at once with `executionId`; the
  responsive mode waits up to 40 s, longer than a scene action can. "Wait" reads
  `GET /scenarios/{id}/executions/{executionId}` after 2, 3, 4, 5, 5… s within the scene budget
  (25 s from the call).
- **No scene trigger** at the end of a run: the SDK doctrine forbids an event caused by an action
  (a scene bound to it that runs the scenario again would loop). The result is an output; the
  background follow-up (10 s, 30 s, 1, 2, 5, 10 min; 5 runs at most, the oldest dropped) only
  updates the status, in memory.
- **Caps**: runs over a rolling 24 hours (1 to 1000, 10 by default) and 30 days (1 to 30000, 200 by
  default), plus 6 requests per minute, all counted before the request and saved in /data (no
  save: spare budget of 2 runs per 24 hours in memory, monotonic clock). The spare budget is in
  memory only, so it is given back at each module start (accepted, r1 M1: runs come from scenes,
  never from a timer, unlike weatherbit whose timer calls drained it on a restart loop; making it
  stricter would forbid every run with a read-only /data). A /data that is valid JSON without a
  `calls` list (or with `sent` of another type) is unreadable (spare budget, never overwritten);
  an unreadable `calls` entry counts for 1 run now. Way out of a foreign file: delete it. Rolling windows on the
  monotonic clock, dated by the wall clock in /data only.
- **What counts**: everything that left, except a connection refused before sending and a 429
  with `IM310` (documented "no execution was started"). Any other 4xx counts ("Make refused the
  run, counted all the same"): the documentation does not describe them as "not run" (lesson of
  lot 27). Never a retry.
- **Pauses**: 429 (Retry-After, else 60 s doubled) and 5xx (60 s doubled), 6 h at most, in /data;
  a scenario after 3 refusals in a row (400, 422, 3xx, other 4xx) pauses alone; a 403 (scope, plan:
  shared cause) pauses all scenarios from the first one; lifted by saving
  the configuration or a success of the button. Reads (execution, details) have their own pause
  after a 429/5xx, in memory, and never block a run.
- **Reads**: the button reads at most once per 10 s (3 GETs per click); the follow-up of a run reads
  nothing with a refused token. A follow-up that ends without a final state sets the result to
  UNKNOWN ("follow-up stopped, state unknown").
- **Refused token** (401 on a run or the button only): the SHA-256 of the token in memory during
  the run (a new token is tried even if its marks match), two 8-bit HMAC marks under a random salt
  in /data for a restart (1 in 65,536 to block a new token by chance; the button tries it anyway).
  A new token typed lifts the refusal; a 2xx with the token lifts it. A 401/403 on an execution
  read is not a refusal (secondary route).
- **Unknown scenario** (404 on a run or the button): `zone:id` kept in /data (not a secret),
  lifted by a new id/zone or a success of the button.
- **Texts of Make**: never in a log or the status (only the error code of a 4xx body, checked
  against `^[A-Z]{2,4}\d{1,5}$`, and the error name of an execution, letters and digits only).
  The error text of an execution goes only to the `error` output of the scene (control characters
  removed, the token masked, 300 characters). Scenario names in the button: 30 characters.
- **Button budget** 18 s from the click (three reads of 5 s at most), scene budget 25 s (manifest
  45 s, Gladys' 15 s wait for the connection included); one run request at a time, a queue of 10;
  one read at a time.
- **Workflows**: `timeout-minutes: 30` added to the CI jobs (rule of the review sheet), as in
  gladys-zapier.

## Next patch

- Review r2 minors (`_lots/lot28/reviews/make-r2.md`, documented, no fix required): a 403 specific to one scenario pauses the others for 60 s; a foreign /data file keeps the module on the spare budget until it is deleted.
