# Make for Gladys Assistant

Unofficial integration, not affiliated with Make (formerly Integromat). It has never been tested
with a real Make account yet: it was built and tested against fake servers written after the
official API documentation (`developers.make.com/api-documentation`). Please report how it goes.

## What it does

- The scene action **Run a Make scenario** starts one of the three scenarios typed in the
  configuration, through the Make API (`POST /scenarios/{id}/run`). A scene cannot run any other
  scenario of your account.
- With **Wait for the result: yes**, the action reads the execution a few times (after 2, 5, 9,
  14, 19 s…) and gives its result if it ends within the budget of the scene (about 20 s). Outputs
  for the next actions: `execution_id`, `status` (`STARTED` without waiting, then `RUNNING`,
  `SUCCESS`, `WARNING`, `ERROR`, `PAUSED` or `UNKNOWN` when the status could not be read) and
  `error` (the error of Make, 300 characters at most).
- A run that has not ended is followed in the background (reads 10 s, 30 s, 1 min, 2 min, 5 min
  and 10 min after the run, then no more): the integration status shows the last result of each
  scenario (success, warning, error and the name of the error). This follow-up is lost on a
  restart.
- The button **Check the scenarios** reads the name and state of each scenario (active, paused,
  invalid, incomplete executions). It runs nothing and uses no operation.

Make is called only by the scene action (and the follow-up of its run) and by the button: never
at start, on a reconnection or on a configuration change. No scene trigger is fired at the end of
a run: a scene started by it that runs the scenario again would loop. Use the outputs of the
action instead.

## Requirements

- Gladys Assistant 5.1 or later (scene actions).
- **A paid Make plan**: the Make API is reserved to paid plans for most of its endpoints.
- An API token: in Make, open your profile, tab **API access**, **Add token**, and tick only the
  scopes **scenarios:read** and **scenarios:run**.
- The scenario must be **active** (Make refuses to run an inactive scenario). To run it only when
  Gladys asks, set its schedule to **On demand**.

## Configuration

- **Make API token**: kept by Gladys in its database, never shown again, sent only to the Make
  API of the zone chosen, and never written in the logs, the status or `/data`. A token that does
  not read (16 to 200 characters, no space) is refused and never shown back.
- **Zone of the Make account**: the start of the address of your account (`https://eu1.make.com/…`
  is `eu1`; `eu2`, `us1`, `us2`).
- **Scenario 1 to 3**: the digits in the address of the scenario (`…/scenarios/1234567/edit` is
  `1234567`).
- **Maximum runs over 24 hours** (1 to 1000, 10 by default) and **over 30 days** (1 to 30000, 200
  by default), all scenarios together.

## Costs and caps

Each run uses operations (or credits) of your Make plan, as many as the modules of the scenario
process. The module counts **runs**, not operations: divide what your plan allows by what one
run uses. The 30-day cap is a rolling 30 days, not your Make billing month.

- A run is counted, and the count saved in `/data`, **before** its request leaves: the count
  survives a restart.
- At most **6 runs per minute**, whatever the caps.
- When `/data` cannot keep the count (unreadable, too slow, or a save failing), only a **spare
  budget of 2 runs per 24 hours** leaves, counted in memory; beyond, runs are refused until
  `/data` works again. The status says it.
- A run without a clear answer (a timeout, a cut connection, a 5xx) stays counted and is **not
  tried again**: a second try could run the scenario twice. A refusal by Make (a 4xx answer)
  is counted too, since the documentation does not say that nothing ran. The run is given back
  only when nothing left (a name or connection refused before sending) or when Make answers 429
  with the code `IM310`, documented as "no execution was started".

## When Make refuses

- **401** on a run or on the button: the token is refused. No scene uses it again (two 8-bit
  fingerprints kept in `/data`, never the token). A new token typed in the configuration is
  tried at once; the button may try the refused token again, and its success lifts the refusal.
  A 401 when reading the status of an execution is not taken as a refusal of the token.
- **404** on a run: Make knows no such scenario in this zone. Scenes no longer run it, until its
  id or the zone changes, or the button finds it.
- **429** (operations or credits used up, organisation paused): no scenario is run for the time
  Make gives (`Retry-After`), otherwise 60 s doubled on repeat, 6 h at most; kept across a restart.
- **5xx**: a pause of 60 s, doubled on repeat, 6 h at most.
- **400, 403, 422**: from the third refusal in a row of one scenario, a pause of that scenario
  only (60 s, doubled, 6 h at most); saving the configuration or a success of the button lifts it.

## Limits

- No events from Make to Gladys in this version (a Make webhook calling Gladys is a later idea).
- The Celonis zones of Make are not offered.
- The module counts its own runs only; your Make dashboard shows the real operations.
