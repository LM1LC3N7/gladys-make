// -----------------------------------------------------------------------------
// Keys of the manifest, bounds and delays. The manifest keys are forever: a
// renamed key is a removed key for every scene and configuration using it.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

/** The version of this integration, from package.json (copied in the image). */
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const VERSION = pkg.version;
export const USER_AGENT = `gladys-make/${VERSION} (+https://github.com/LM1LC3N7/gladys-make)`;

/**
 * The zones of Make (developers.make.com, "Web API v2", servers of the
 * OpenAPI document, read on 2026-12-04): the zone shows in the address of the
 * account (https://eu1.make.com/…). The Celonis zones are left out (TODO.md).
 */
export const ZONES = ['eu1', 'eu2', 'us1', 'us2'];
export const apiBase = (zone) => `https://${zone}.make.com/api/v2`;

export const CONFIG = {
  TOKEN: 'api_token',
  ZONE: 'zone',
  SCENARIOS: ['scenario_1', 'scenario_2', 'scenario_3'],
  MAX_PER_DAY: 'max_runs_per_day',
  MAX_PER_MONTH: 'max_runs_per_month',
};

/** The scenario choices of the scene action: the slot of the configuration. */
export const SLOTS = ['1', '2', '3'];

export const ACTIONS = { CHECK: 'check_scenarios' };
export const SCENE_ACTIONS = { RUN: 'run_scenario' };

/** Defaults, mirrored by the manifest (test/manifest.test.js ties them). */
export const DEFAULTS = {
  [CONFIG.ZONE]: 'eu1',
  [CONFIG.MAX_PER_DAY]: 10,
  [CONFIG.MAX_PER_MONTH]: 200,
};
/** Integer bounds [min, max] of the numeric options. */
export const BOUNDS = {
  [CONFIG.MAX_PER_DAY]: [1, 1000],
  [CONFIG.MAX_PER_MONTH]: [1, 30000],
};

/** A scenario id: an integer of Make, typed as digits. */
export const SCENARIO_ID = /^[1-9]\d{0,11}$/;
/** An execution id as Make gives it (a hex string); anything else is not used. */
export const EXECUTION_ID = /^[A-Za-z0-9-]{1,100}$/;
/** The API token: printable ASCII, no space (a Make token is a UUID). */
export const TOKEN = /^[\x21-\x7e]{16,200}$/;

/** The windows of the caps: a rolling 24 hours and a rolling 30 days, in ms. */
export const DAY = 24 * 60 * 60_000;
export const MONTH = 30 * DAY;
/** At most this many runs per rolling minute, whatever the caps (a scene in a loop). */
export const MAX_PER_MINUTE = 6;
export const MINUTE = 60_000;
/**
 * Runs allowed over 24 hours while /data cannot keep the count (unreadable,
 * too slow, a save failing): counted in memory only.
 */
export const SPARE_RUNS = 2;

/** Longest scenario inputs (a JSON object), serialized. */
export const MAX_INPUTS_BYTES = 8 * 1024;
/** A scenario name shown at most this long (the button, the status). */
export const NAME_MAX = 30;
/** An error message of Make given to the scene at most this long. */
export const ERROR_MAX = 300;

/** The run request, from the first byte to the last byte of the answer. */
export const HTTP_TIMEOUT = 10_000;
/** A read (scenario details, execution status). */
export const READ_TIMEOUT = 5_000;
/** Make answers a few KB; outputs of an execution may be more: anything larger is not read. */
export const MAX_ANSWER_BYTES = 64 * 1024;
/** An error body is read only for its code (IM310…). */
export const MAX_ERROR_BYTES = 4 * 1024;
/**
 * Scene action budget: the manifest's timeout_seconds (45 s) counts from the
 * moment the scene reaches the action, Gladys' own wait for the connection
 * (up to 15 s) included: 25 s here leave that room.
 */
export const SCENE_BUDGET = 25_000;
/** Button budget, from the click: under the manifest's timeout_seconds (20 s). */
export const BUTTON_BUDGET = 18_000;
/** Runs in the queue, the one in flight included (one run request at a time). */
export const MAX_QUEUE = 10;

/** Pause after a 429 or a 5xx: Retry-After when given, bounded, growing on repeat. */
export const PAUSE_MIN = 60_000;
export const PAUSE_MAX = 6 * 60 * 60_000;
/** Pause of one scenario after 3 refusals (4xx) in a row, doubled on repeat. */
export const CLIENT_ERRORS = 3;

/** The button reads (3 requests at most) at most once per this time. */
export const CHECK_GAP = 10_000;

/** The reads of a scene waiting for the end of its run, from the run on. */
export const WAIT_STEPS = [2_000, 3_000, 4_000, 5_000];
/** The reads of a run followed in the background (from the run on): about 18 min. */
export const FOLLOW_STEPS = [10_000, 30_000, 60_000, 120_000, 300_000, 600_000];
/** Runs followed at the same time; beyond, the oldest is dropped. */
export const MAX_FOLLOWED = 5;

/** /data: a read taking longer counts as unreadable (read again every 10 s). */
export const LOAD_TIMEOUT = 3_000;
export const STORE_RETRY = 10_000;
export const SAVE_TIMEOUT = 3_000;
export const STATUS_TIMEOUT = 4_000;
export const MAX_STATE_BYTES = 128 * 1024;
/** Runs remembered for the caps (beyond, the oldest are merged). */
export const MAX_CALLS_KEPT = 1000;

/** What a run needs before the deadline: the save before it, the request, a margin. */
export const SEND_MARGIN = HTTP_TIMEOUT + SAVE_TIMEOUT + 500;
