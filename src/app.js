// -----------------------------------------------------------------------------
// The integration: a scene starts a Make scenario, the module follows its
// execution and shows its state and errors.
//
//   - "Run a Make scenario" (scene action): one POST /scenarios/{id}/run for
//     one of the three scenarios of the configuration (a scene never names
//     another one). With "wait for the result", the module reads the
//     execution a few times within the scene's budget and gives its status
//     and error as outputs; otherwise (or when it runs longer) it reads it in
//     the background, spaced, about 18 minutes at most, for the status.
//   - "Check the scenarios" (button): reads the details of each scenario
//     (name, active, paused, invalid, incomplete executions). Never runs one.
//
// Make is called at no other time: nothing at start, on a reconnection, on a
// configuration change, nor by a timer other than the follow-up of a run.
// No scene event is fired (a scene bound to the end of a run that runs it
// again would loop): the result is an output of the action.
//
// Guards, in the order a run meets them:
//   - the fields: a known scenario slot, inputs as a JSON object of 8 KB;
//   - one run request in flight at a time (a queue of 10, each job with its
//     own deadline: a job whose time is over sends nothing);
//   - a pause after a 429 (Retry-After, bounded 60 s to 6 h) or a 5xx (60 s,
//     doubled on repeat, 6 h at most), kept in /data;
//   - a token Make refused (401) is never used again by a scene: two 8-bit
//     salted fingerprints in /data (and, during the run, the token itself
//     compared in memory: a new token is always tried); lifted by a new token
//     or a success of the button;
//   - a scenario Make does not know (404) is not run again by a scene, until
//     its id or zone changes or the button finds it;
//   - a scenario refused 3 times in a row (4xx) pauses, alone;
//   - the caps: runs counted over the last 24 hours and the last 30 days,
//     plus this run, must not pass the caps; at most 6 runs per minute. A run
//     is counted and the count SAVED in /data before its request leaves.
//     When /data cannot keep it (unreadable, too slow, a save failing), only
//     the spare budget leaves: 2 runs per 24 hours, counted in memory;
//   - a run that may have started (timeout, connection cut, 5xx, an answer
//     the documentation does not describe as "not run") is counted and never
//     tried again.
//
// The token and the inputs never reach a log, the status nor /data. Clocks:
// `monotonic` decides (caps, pauses, deadlines); `now` (wall) only dates /data.
// -----------------------------------------------------------------------------

import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  BUTTON_BUDGET,
  CHECK_GAP,
  CLIENT_ERRORS,
  DAY,
  FOLLOW_STEPS,
  LOAD_TIMEOUT,
  MAX_CALLS_KEPT,
  MAX_FOLLOWED,
  MAX_INPUTS_BYTES,
  MAX_PER_MINUTE,
  MAX_QUEUE,
  MINUTE,
  MONTH,
  PAUSE_MAX,
  PAUSE_MIN,
  READ_TIMEOUT,
  SAVE_TIMEOUT,
  SCENE_BUDGET,
  SEND_MARGIN,
  SLOTS,
  SPARE_RUNS,
  STATUS_TIMEOUT,
  STORE_RETRY,
  WAIT_STEPS,
} from './constants.js';
import { normalizeConfig } from './config.js';
import { FINAL_STATES, MakeError, getExecution, getScenario, runScenario } from './http.js';
import { T, checkLine, join, reasonMessage, sceneError } from './i18n.js';

const realTimers = { setTimeout, clearTimeout };
const CONFIG_RETRY = [5_000, 10_000, 30_000, 60_000, 300_000];
const PAUSE_WHY = ['rate_limited', 'server'];

/** A refused run. `code` is a key of T.reason; `sent`: 'no', 'maybe' or 'refused'. */
export class NotSent extends Error {
  constructor(code, sent = 'no') {
    super(code);
    this.name = 'NotSent';
    this.code = code;
    this.sent = sent;
  }
}

/** An 8-bit fingerprint of the token under a label: enough to recognise it, never to find it back. */
export const tokenMark = (salt, label, token) =>
  createHmac('sha256', salt).update(`${label}:${token}`).digest('hex').slice(0, 2);
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

export class App {
  constructor({
    gladys,
    logger = console,
    now = Date.now,
    monotonic = () => performance.now(),
    timers = realTimers,
    store,
    fetchImpl = (...args) => globalThis.fetch(...args),
    random = (n) => randomBytes(n).toString('hex'),
  }) {
    Object.assign(this, { gladys, logger, now, monotonic, timers, store, fetchImpl, random });
    this.config = undefined;
    this.configTries = 0;
    this.configTimer = undefined;
    this.configReading = undefined;
    /** /data: undefined (not read yet), 'ok', 'missing' or 'unreadable'. */
    this.dataState = undefined;
    this.loading = undefined;
    this.loadTimer = undefined;
    this.storeTimer = undefined;
    this.saveFailed = false;
    this.salt = undefined;
    /**
     * The token Make refused: `{ a, b }` (two 8-bit marks, from /data) and,
     * when the refusal was seen by this process, `mem` (its SHA-256, memory only).
     */
    this.tokenRefusal = undefined;
    /** Scenarios Make did not know: slot -> `zone:id`. */
    this.refused = {};
    /** Runs counted for the caps: { mono, wall, n }. */
    this.calls = [];
    /** Runs that left while /data could not keep them (monotonic, memory only). */
    this.spare = [];
    this.pause = { untilMono: 0, untilWall: 0, why: undefined, streak: 0 };
    this.pauseTimer = undefined;
    /** Reads (details, executions) after a 429/5xx: memory only. */
    this.readPause = { untilMono: 0, streak: 0 };
    /** Monotonic time of the last check by the button (its reads are spaced). */
    this.lastCheck = undefined;
    /** Requests that left (given back or not): the per-minute bound, { mono, wall }, kept in /data. */
    this.sent = [];
    /** Per scenario: 4xx in a row and, from the third, a pause of THAT scenario. Kept in /data. */
    this.clientErrors = {};
    this.clientTimers = {};
    /** Runs followed in the background: executionId -> { slot, scenarioId, zone, at, timer }. */
    this.followed = new Map();
    /** The last result known per slot: { status, errorName }. Memory only. */
    this.results = {};
    this.sleepers = new Set();
    this.queue = Promise.resolve();
    this.reads = Promise.resolve();
    this.waiting = 0;
    this.running = false;
    this.generation = 0;
    this.lastStatus = undefined;
    this.statusJob = Promise.resolve();
  }

  // --- Life cycle ---------------------------------------------------------------

  async start() {
    this.running = true;
    const gen = (this.generation += 1);
    this.loadState();
    await this.readConfig(gen);
  }

  /** Every (re)connection: started once, then the config read again. Make is not called. */
  async connected() {
    if (!this.running) return this.start();
    this.lastStatus = undefined;
    await this.readConfig(this.generation);
    this.publishStatus();
  }

  async stop() {
    this.running = false;
    this.generation += 1;
    for (const key of ['configTimer', 'loadTimer', 'storeTimer', 'pauseTimer']) {
      if (this[key]) this.timers.clearTimeout(this[key]);
      this[key] = undefined;
    }
    for (const timer of Object.values(this.clientTimers)) this.timers.clearTimeout(timer);
    this.clientTimers = {};
    for (const item of this.followed.values()) this.timers.clearTimeout(item.timer);
    this.followed.clear();
    for (const wake of [...this.sleepers]) wake(false);
    await this.idle();
  }

  /** Resolves when the queued jobs, the reads and the status are done (tests, stop). */
  async idle() {
    await this.queue;
    await this.reads;
    await this.statusJob;
  }

  /** Waits `ms`; resolves false at once when the app stops. */
  sleep(ms) {
    return new Promise((resolve) => {
      let timer;
      const wake = (value) => {
        this.timers.clearTimeout(timer);
        this.sleepers.delete(wake);
        resolve(value);
      };
      this.sleepers.add(wake);
      timer = this.timers.setTimeout(() => wake(true), ms);
    });
  }

  // --- Configuration ------------------------------------------------------------

  /** Reads the configuration; on failure, again later, spaced, without end. */
  async readConfig(gen) {
    if (this.configReading) return this.configReading;
    this.configReading = (async () => {
      try {
        const raw = await this.gladys.getConfig();
        if (gen !== this.generation) return;
        this.applyConfig(raw);
      } catch (err) {
        if (gen !== this.generation) return;
        const delay = CONFIG_RETRY[Math.min(this.configTries, CONFIG_RETRY.length - 1)];
        this.configTries += 1;
        this.logger.warn(
          `Configuration not read (${err?.code ?? err?.name ?? 'error'}): new try in ${delay / 1000} s`,
        );
        if (!this.config)
          this.publishStatus({ connected: false, message: T.status.config_unread(delay / 1000) });
        if (this.configTimer) this.timers.clearTimeout(this.configTimer);
        this.configTimer = this.timers.setTimeout(() => {
          this.configTimer = undefined;
          if (this.running && gen === this.generation) this.readConfig(gen);
        }, delay);
      } finally {
        this.configReading = undefined;
      }
    })();
    return this.configReading;
  }

  applyConfig(raw) {
    const before = this.config;
    this.config = normalizeConfig(raw ?? {});
    this.configTries = 0;
    if (this.configTimer) this.timers.clearTimeout(this.configTimer);
    this.configTimer = undefined;
    // A new token is always tried: its marks could match the refused one by chance.
    if (before && this.tokenRefusal && before.token !== this.config.token) {
      this.tokenRefusal = undefined;
      this.save();
    }
    this.publishStatus();
  }

  /**
   * onConfigUpdated: nothing is called, only the status changes. A scenario
   * whose id or zone changed loses its refusal; saving the configuration
   * lifts the pauses of the scenarios after 4xx in a row.
   */
  configUpdated(raw) {
    const before = this.config;
    this.applyConfig(raw);
    let changed = false;
    for (const slot of Object.keys(this.refused)) {
      if (this.refused[slot] !== this.scenarioKey(slot)) {
        delete this.refused[slot];
        changed = true;
      }
    }
    if (Object.keys(this.clientErrors).length) {
      this.clearClient();
      changed = true;
    }
    if (before && before.zone !== this.config.zone) {
      const slots = new Set();
      for (const item of this.followed.values()) {
        this.timers.clearTimeout(item.timer);
        slots.add(item.slot);
      }
      this.followed.clear();
      for (const slot of slots) this.lose(slot);
      changed = changed || slots.size > 0;
    }
    if (changed) {
      this.save();
      this.publishStatus();
    }
  }

  /** `zone:id` of a slot in the current configuration, or undefined. */
  scenarioKey(slot, config = this.config) {
    const id = config?.scenarios[slot];
    return id ? `${config.zone}:${id}` : undefined;
  }

  /** The config for a request: read once more (bounded) when not read yet. */
  async configForSend() {
    if (!this.config && this.running) {
      let timer;
      const late = new Promise((resolve) => {
        timer = this.timers.setTimeout(resolve, 3_000);
      });
      await Promise.race([this.readConfig(this.generation), late]);
      this.timers.clearTimeout(timer);
    }
    if (!this.config) throw new NotSent('config_unread');
    return this.config;
  }

  // --- /data ----------------------------------------------------------------------

  /**
   * One read at a time. A read that takes more than 3 s counts as unreadable
   * for now (its result is still applied if it ends); unreadable: read again
   * every 10 s.
   */
  loadState() {
    if (this.loading || this.dataState === 'ok' || this.dataState === 'missing') return;
    const gen = this.generation;
    this.loading = Promise.resolve()
      .then(() => this.store.load())
      .catch(() => ({ status: 'unreadable' }))
      .then((result) => {
        this.loading = undefined;
        if (this.loadTimer) this.timers.clearTimeout(this.loadTimer);
        this.loadTimer = undefined;
        if (gen !== this.generation || !this.running) return;
        this.restore(result);
      });
    if (this.loadTimer) this.timers.clearTimeout(this.loadTimer);
    this.loadTimer = this.timers.setTimeout(() => {
      this.loadTimer = undefined;
      if (this.loading && gen === this.generation && this.running) {
        this.restore({ status: 'unreadable' });
      }
    }, LOAD_TIMEOUT);
  }

  /** The next read of an unreadable /data, 10 s later (later again while one hangs). */
  retryLoad() {
    if (this.storeTimer || !this.running) return;
    this.storeTimer = this.timers.setTimeout(() => {
      this.storeTimer = undefined;
      if (!this.running) return;
      if (this.loading) this.retryLoad();
      else this.loadState();
    }, STORE_RETRY);
  }

  /** Before a run: the first read of /data is awaited, bounded (then the spare budget decides). */
  async dataForSend() {
    if (this.dataState === undefined && this.running) {
      let timer;
      const late = new Promise((resolve) => {
        timer = this.timers.setTimeout(resolve, LOAD_TIMEOUT + 100);
      });
      await Promise.race([this.loading ?? Promise.resolve(), late]);
      this.timers.clearTimeout(timer);
    }
  }

  /** Whether /data keeps the count: read, and the last save went through. */
  dataSafe() {
    return (this.dataState === 'ok' || this.dataState === 'missing') && !this.saveFailed;
  }

  restore(result) {
    if (result.status === 'unreadable') {
      if (this.dataState !== 'unreadable')
        this.logger.warn('/data is unreadable or too slow: read again every 10 s');
      this.dataState = 'unreadable';
      this.publishStatus();
      this.retryLoad();
      return;
    }
    const data = result.status === 'ok' ? result.data : {};
    // A file this module wrote always holds a `calls` list (and a `sent` list):
    // valid JSON without one is not ours (or is damaged), never an empty count.
    // Only a missing file is empty. Told apart as an unreadable one: spare
    // budget only, read again every 10 s, never overwritten.
    if (
      result.status === 'ok' &&
      (!Array.isArray(data.calls) || (data.sent !== undefined && !Array.isArray(data.sent)))
    ) {
      this.restore({ status: 'unreadable' });
      return;
    }
    const wall = this.now();
    const mono = this.monotonic();
    // The runs of the last 30 days. A future wall date (a clock behind at
    // boot) is kept as written, so the entry lasts longer once the clock is
    // right again, never shorter; at most one window ahead.
    const kept = [];
    for (const item of Array.isArray(data.calls) ? data.calls.slice(-MAX_CALLS_KEPT) : []) {
      const count = item?.n;
      if (
        typeof item?.wall !== 'number' ||
        !Number.isFinite(item.wall) ||
        !Number.isInteger(count) ||
        count < 1 ||
        count > 1_000_000
      ) {
        // An entry that does not read still stands for one run, now: never ignored.
        kept.push({ mono, wall, n: 1 });
        continue;
      }
      const age = Math.max(0, wall - item.wall);
      if (age >= MONTH) continue;
      kept.push({ mono: mono - age, wall: Math.min(item.wall, wall + MONTH), n: count });
    }
    this.calls = [...kept, ...this.calls];
    this.trimCalls();
    const until = data.pause?.until;
    if (typeof until === 'number' && Number.isFinite(until) && until > wall) {
      const why = PAUSE_WHY.includes(data.pause.why) ? data.pause.why : 'server';
      const left = Math.min(until - wall, PAUSE_MAX);
      if (mono + left > this.pause.untilMono) this.setPause(left, why, false);
    }
    const streak = data.pause?.streak;
    if (Number.isInteger(streak) && streak >= 0 && streak < 20) {
      this.pause.streak = Math.max(this.pause.streak, streak);
    }
    for (const item of Array.isArray(data.sent) ? data.sent.slice(-50) : []) {
      if (typeof item !== 'number' || !Number.isFinite(item)) continue;
      const age = Math.max(0, wall - item);
      if (age < MINUTE) this.sent.push({ mono: mono - age, wall: Math.min(item, wall) });
    }
    const client = data.client && typeof data.client === 'object' ? data.client : {};
    for (const slot of SLOTS) {
      const item = client[slot];
      if (!item || !Number.isInteger(item.count) || item.count < 1 || item.count > 1000) continue;
      if (this.clientErrors[slot]) continue;
      const left =
        typeof item.until === 'number' && Number.isFinite(item.until)
          ? Math.min(Math.max(0, item.until - wall), PAUSE_MAX)
          : 0;
      this.clientErrors[slot] = {
        count: item.count,
        untilMono: mono + left,
        untilWall: wall + left,
      };
      if (left > 0) this.armClientTimer(slot, left);
    }
    const refused = data.refused && typeof data.refused === 'object' ? data.refused : {};
    for (const slot of SLOTS) {
      if (typeof refused[slot] === 'string' && /^[a-z0-9]{3}:\d{1,12}$/.test(refused[slot])) {
        this.refused[slot] ??= refused[slot];
      }
    }
    if (typeof data.salt === 'string' && /^[0-9a-f]{32}$/.test(data.salt)) {
      this.salt = data.salt;
      const t = data.token;
      if (this.tokenRefusal?.mem) {
        // Refused during this run, before /data was read: marked again under its salt.
        this.tokenRefusal.a = tokenMark(this.salt, 'a', this.refusedToken);
        this.tokenRefusal.b = tokenMark(this.salt, 'b', this.refusedToken);
      } else if (t && /^[0-9a-f]{2}$/.test(t.a) && /^[0-9a-f]{2}$/.test(t.b)) {
        this.tokenRefusal = { a: t.a, b: t.b };
      }
    }
    this.dataState = result.status;
    this.publishStatus();
  }

  snapshot() {
    const t = this.tokenRefusal;
    return {
      salt: this.salt,
      token: t && t.a && t.b ? { a: t.a, b: t.b } : undefined,
      refused: { ...this.refused },
      pause:
        this.pause.untilMono > this.monotonic()
          ? { until: this.pause.untilWall, why: this.pause.why, streak: this.pause.streak }
          : { streak: this.pause.streak },
      calls: this.calls.map(({ wall, n }) => ({ wall, n })),
      sent: this.sent.map(({ wall }) => wall),
      client: Object.fromEntries(
        Object.entries(this.clientErrors).map(([slot, c]) => [
          slot,
          { count: c.count, until: c.untilWall },
        ]),
      ),
    };
  }

  /** Saves the state, bounded in time; never over an unread or unreadable /data. Resolves true when saved. */
  async save() {
    if (this.dataState !== 'ok' && this.dataState !== 'missing') return false;
    if (!this.salt) this.salt = this.random(16);
    let timer;
    const late = new Promise((resolve) => {
      timer = this.timers.setTimeout(() => resolve('timeout'), SAVE_TIMEOUT);
    });
    try {
      const job = Promise.resolve()
        .then(() => this.store.save(this.snapshot()))
        .then(() => 'ok');
      job.catch(() => {});
      const outcome = await Promise.race([job, late]);
      if (outcome !== 'ok') this.logger.warn('/data not saved in time');
      else if (this.dataState === 'missing') this.dataState = 'ok';
      this.noteSave(outcome === 'ok');
      return outcome === 'ok';
    } catch (err) {
      this.logger.warn(`/data not saved: ${err?.code ?? 'error'}`);
      this.noteSave(false);
      return false;
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  noteSave(ok) {
    if (this.saveFailed === !ok) return;
    this.saveFailed = !ok;
    this.publishStatus();
  }

  // --- Guards -----------------------------------------------------------------------

  /** Whether Make refused this token (in memory: the token itself; from /data: both marks). */
  isTokenRefused(token) {
    const t = this.tokenRefusal;
    if (!t) return false;
    if (t.mem) return t.mem === sha256(token);
    return Boolean(
      this.salt &&
      tokenMark(this.salt, 'a', token) === t.a &&
      tokenMark(this.salt, 'b', token) === t.b,
    );
  }

  refuseToken(token) {
    if (!this.salt) this.salt = this.random(16);
    this.refusedToken = token;
    this.tokenRefusal = {
      mem: sha256(token),
      a: tokenMark(this.salt, 'a', token),
      b: tokenMark(this.salt, 'b', token),
    };
  }

  /** A 2xx with this token: any refusal of it is lifted. */
  acceptToken() {
    if (!this.tokenRefusal) return false;
    this.tokenRefusal = undefined;
    this.refusedToken = undefined;
    return true;
  }

  /** A pause of `ms` (60 s to 6 h; a pause read back from /data keeps its remaining time). */
  setPause(ms, why, grow = true) {
    const delay = Math.min(PAUSE_MAX, Math.max(grow ? PAUSE_MIN : 1, ms));
    this.pause.untilMono = this.monotonic() + delay;
    this.pause.untilWall = this.now() + delay;
    this.pause.why = why;
    if (grow) this.pause.streak = Math.min(this.pause.streak + 1, 19);
    if (this.pauseTimer) this.timers.clearTimeout(this.pauseTimer);
    this.pauseTimer = undefined;
    if (!this.running) return;
    this.pauseTimer = this.timers.setTimeout(() => {
      this.pauseTimer = undefined;
      this.publishStatus();
    }, delay + 1);
  }

  paused(mono) {
    return mono < this.pause.untilMono;
  }

  /** Beyond MAX_CALLS_KEPT entries, the two oldest are merged at the date of the newer one. */
  trimCalls() {
    while (this.calls.length > MAX_CALLS_KEPT) {
      const [a, b] = this.calls;
      this.calls.splice(0, 2, { mono: b.mono, wall: b.wall, n: a.n + b.n });
    }
  }

  /** Runs counted in the `window` before `mono` (the 30-day window prunes the list). */
  used(mono, window) {
    this.calls = this.calls.filter((c) => mono - c.mono < MONTH);
    return this.calls.filter((c) => mono - c.mono < window).reduce((sum, c) => sum + c.n, 0);
  }

  /** Runs of the spare budget in the last 24 hours. */
  spareUsed(mono) {
    this.spare = this.spare.filter((at) => mono - at < DAY);
    return this.spare.length;
  }

  sendsLastMinute(mono) {
    this.sent = this.sent.filter((at) => mono - at.mono < MINUTE);
    return this.sent.length;
  }

  clientPaused(slot, mono) {
    const c = this.clientErrors[slot];
    return Boolean(c && mono < c.untilMono);
  }

  clearClient(slot) {
    for (const key of slot ? [slot] : Object.keys(this.clientErrors)) {
      delete this.clientErrors[key];
      if (this.clientTimers[key]) this.timers.clearTimeout(this.clientTimers[key]);
      delete this.clientTimers[key];
    }
  }

  armClientTimer(slot, delay) {
    if (this.clientTimers[slot]) this.timers.clearTimeout(this.clientTimers[slot]);
    delete this.clientTimers[slot];
    if (!this.running) return;
    this.clientTimers[slot] = this.timers.setTimeout(() => {
      delete this.clientTimers[slot];
      this.publishStatus();
    }, delay + 1);
  }

  // --- Running ----------------------------------------------------------------------

  /** The fields of the scene action, checked; throws NotSent. */
  static readFields(fields, config) {
    const slot =
      typeof fields.scenario === 'string' ? fields.scenario.trim() : String(fields.scenario ?? '');
    if (!SLOTS.includes(slot)) throw new NotSent('bad_slot');
    if (config.issues.includes('bad_token')) throw new NotSent('bad_token');
    if (!config.token) throw new NotSent('no_token');
    if (config.issues.includes('bad_zone')) throw new NotSent('bad_zone');
    if (config.issues.includes(`bad_scenario_${slot}`)) throw new NotSent('bad_scenario');
    const scenarioId = config.scenarios[slot];
    if (!scenarioId) throw new NotSent('no_scenario');
    const raw = typeof fields.inputs === 'string' ? fields.inputs.trim() : '';
    if (Buffer.byteLength(raw) > MAX_INPUTS_BYTES) throw new NotSent('inputs_too_large');
    let inputs = {};
    if (raw) {
      try {
        inputs = JSON.parse(raw);
      } catch {
        throw new NotSent('bad_inputs');
      }
      if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) {
        throw new NotSent('bad_inputs');
      }
    }
    const wait = fields.wait === 'yes' || fields.wait === true;
    return { slot, scenarioId, inputs, wait };
  }

  /**
   * Runs the scenario of `fields.scenario`. Resolves
   * `{ execution_id, status, error }`; throws NotSent when nothing left (or
   * with `sent` 'maybe'/'refused' when Make may have started it).
   */
  async run(fields = {}, { budget = SCENE_BUDGET } = {}) {
    const called = this.monotonic();
    const deadline = called + budget;
    const config = await this.configForSend();
    const job = App.readFields(fields, config);
    await this.dataForSend();
    if (this.waiting >= MAX_QUEUE) throw new NotSent('queue_full');
    this.waiting += 1;
    const gen = this.generation;
    const ctx = { ...job, zone: config.zone, token: config.token, deadline, gen };
    const queued = this.queue.then(() => this.runOne(ctx));
    this.queue = queued.catch(() => {});
    let executionId;
    try {
      executionId = await queued;
    } finally {
      this.waiting -= 1;
    }
    const startedAt = this.monotonic();
    let result = { status: 'STARTED', error: '' };
    if (job.wait && executionId) result = await this.waitResult(ctx, executionId, startedAt);
    if (executionId && !FINAL_STATES.includes(result.status) && this.running) {
      this.follow(ctx, executionId, startedAt);
    }
    if (!executionId) this.lose(job.slot);
    return { execution_id: executionId, status: result.status, error: result.error };
  }

  /** Why nothing may leave now, or undefined. The clock is read once, by the caller. */
  blocked({ deadline, gen, slot, scenarioId, zone, token }, mono) {
    if (!this.running || gen !== this.generation) return 'stopped';
    if (deadline - mono < SEND_MARGIN) return 'time';
    // The configuration may have changed while the job waited for its turn.
    const c = this.config;
    if (c.token !== token || c.zone !== zone || c.scenarios[slot] !== scenarioId) {
      return 'config_changed';
    }
    if (this.paused(mono)) return `paused_${this.pause.why}`;
    if (this.isTokenRefused(token)) return 'token_refused';
    if (this.refused[slot] === `${zone}:${scenarioId}`) return 'scenario_refused';
    if (this.clientPaused(slot, mono)) return 'paused_client';
    if (this.sendsLastMinute(mono) >= MAX_PER_MINUTE) return 'burst';
    if (this.used(mono, DAY) + 1 > c.maxPerDay) return 'cap_day';
    if (this.used(mono, MONTH) + 1 > c.maxPerMonth) return 'cap_month';
    // /data not read or unreadable: no save will keep this run. A save that
    // failed last time is tried again (below): only its failure decides.
    const readable = this.dataState === 'ok' || this.dataState === 'missing';
    if (!readable && this.spareUsed(mono) >= SPARE_RUNS) return 'data_unsafe';
    return undefined;
  }

  /** The run request; resolves the execution id ('' when the answer did not give one). */
  async runOne(ctx) {
    const { slot, scenarioId, zone, token, inputs, deadline, gen } = ctx;
    const mono = this.monotonic();
    const why = this.blocked(ctx, mono);
    if (why) {
      const out = new NotSent(why);
      if (why.startsWith('paused_')) {
        const until =
          why === 'paused_client' ? this.clientErrors[slot].untilMono : this.pause.untilMono;
        out.minutes = Math.max(1, Math.ceil((until - mono) / 60_000));
      }
      throw out;
    }
    // Counted and saved before the request leaves: a crash after it cannot
    // free the run. Not saved: only the spare budget leaves.
    const entry = { mono, wall: this.now(), n: 1 };
    this.calls.push(entry);
    this.trimCalls();
    const saved = await this.save();
    let spareAt;
    const giveBack = async (code) => {
      this.release(entry, spareAt);
      await this.save();
      throw new NotSent(code);
    };
    if (!saved) {
      const at = this.monotonic();
      if (this.spareUsed(at) + 1 > SPARE_RUNS) await giveBack('data_unsafe');
      spareAt = at;
      this.spare.push(at);
      this.logger.warn('Run counted in memory only (/data cannot keep it): spare budget');
    }
    if (!this.running || gen !== this.generation) await giveBack('stopped');
    if (deadline - this.monotonic() < SEND_MARGIN - SAVE_TIMEOUT) await giveBack('time');
    this.sent.push({ mono: this.monotonic(), wall: this.now() });
    let answer;
    try {
      answer = await runScenario(
        { zone, token, scenarioId, inputs },
        { fetchImpl: this.fetchImpl, now: this.now },
      );
    } catch (err) {
      if (!(err instanceof MakeError)) throw err;
      if (err.sent === 'no') this.release(entry, spareAt);
      this.onFailure(err, ctx);
      this.logger.warn(
        `Run of scenario ${slot} ${err.sent === 'no' ? 'not started' : 'may have started'}: ${err.code}${err.status ? ` (${err.status})` : ''}${err.makeCode ? ` ${err.makeCode}` : ''}`,
      );
      await this.save();
      this.publishStatus();
      // 'refused': Make answered a 4xx the documentation does not describe as
      // "not run" (counted all the same); 'maybe': no clear answer, or a 5xx.
      let sent = 'maybe';
      if (err.sent === 'no') sent = 'no';
      else if (err.status >= 300 && err.status < 500 && err.code !== 'rate_limited')
        sent = 'refused';
      throw new NotSent(err.code, sent);
    }
    // Answered with a 2xx: Make took it.
    this.pause.streak = 0;
    this.clearClient(slot);
    delete this.refused[slot];
    this.acceptToken();
    this.results[slot] = { status: 'RUNNING', errorName: '' };
    await this.save();
    this.publishStatus();
    this.logger.info(`Scenario ${slot} started`);
    return answer.executionId;
  }

  /** Takes a run out of the counts (nothing left), without saving. */
  release(entry, spareAt) {
    const i = this.calls.indexOf(entry);
    if (i >= 0) this.calls.splice(i, 1);
    if (spareAt !== undefined) {
      const j = this.spare.lastIndexOf(spareAt);
      if (j >= 0) this.spare.splice(j, 1);
    }
    this.publishStatus();
  }

  /** What a failed run changes for the next ones (pause, refusal). */
  onFailure(err, { slot, zone, scenarioId, token }) {
    if (err.code === 'unauthorized') {
      this.refuseToken(token);
    } else if (err.code === 'not_found') {
      this.refused[slot] = `${zone}:${scenarioId}`;
    } else if (err.code === 'rate_limited') {
      this.setPause(err.retryAfter ?? PAUSE_MIN * 2 ** this.pause.streak, 'rate_limited');
    } else if (err.code === 'server') {
      this.setPause(Math.max(err.retryAfter ?? 0, PAUSE_MIN * 2 ** this.pause.streak), 'server');
    } else if (err.status >= 300 && err.status < 500) {
      // A scenario refusing every run (400 "not active", 403, a redirect) is
      // not hammered: from the third in a row, a pause of THIS scenario, 60 s
      // doubled each time, 6 h at most. The others go on.
      // A 403 (a missing scope, a plan without API access) is the same for
      // every scenario: from the first one, all of them pause.
      const mono = this.monotonic();
      for (const key of err.status === 403 ? SLOTS : [slot]) {
        const c = (this.clientErrors[key] ??= { count: 0, untilMono: 0, untilWall: 0 });
        c.count += key === slot ? 1 : 0;
        if (err.status === 403) c.count = Math.max(c.count, CLIENT_ERRORS);
        if (c.count >= CLIENT_ERRORS) {
          const delay = Math.min(PAUSE_MAX, PAUSE_MIN * 2 ** Math.min(c.count - CLIENT_ERRORS, 10));
          c.untilMono = mono + delay;
          c.untilWall = this.now() + delay;
          this.armClientTimer(key, delay);
        }
      }
    }
  }

  // --- Following an execution ----------------------------------------------------------

  /**
   * One read of an execution, one read at a time. Resolves
   * `{ status, errorName, error }`, or `{ status: 'UNKNOWN', why }` when not read.
   * A 401/403 here is never a refusal of the token (a secondary route).
   */
  readExecution({ slot, scenarioId, zone }, executionId, timeout = READ_TIMEOUT) {
    const job = this.reads.then(async () => {
      const c = this.config;
      if (!this.running || !c?.token || c.zone !== zone || c.scenarios[slot] !== scenarioId) {
        return { status: 'UNKNOWN', why: 'stopped' };
      }
      if (this.isTokenRefused(c.token)) return { status: 'UNKNOWN', why: 'token_refused' };
      if (this.monotonic() < this.readPause.untilMono) return { status: 'UNKNOWN', why: 'paused' };
      try {
        const out = await getExecution(
          { zone, token: c.token, scenarioId, executionId },
          { fetchImpl: this.fetchImpl, now: this.now, timeout },
        );
        this.readPause.streak = 0;
        return out;
      } catch (err) {
        if (!(err instanceof MakeError)) throw err;
        if (err.code === 'rate_limited' || err.code === 'server') {
          const delay = Math.min(
            PAUSE_MAX,
            Math.max(err.retryAfter ?? 0, PAUSE_MIN * 2 ** this.readPause.streak),
          );
          this.readPause.untilMono = this.monotonic() + delay;
          this.readPause.streak = Math.min(this.readPause.streak + 1, 19);
        }
        this.logger.warn(`Execution of scenario ${slot} not read: ${err.code}`);
        return { status: 'UNKNOWN', why: err.code };
      }
    });
    this.reads = job.catch(() => {});
    return job;
  }

  /** Within the scene's budget: reads the execution until it ends. */
  async waitResult(ctx, executionId, startedAt) {
    let step = 0;
    let last = { status: 'RUNNING', error: '' };
    for (;;) {
      const delay = WAIT_STEPS[Math.min(step, WAIT_STEPS.length - 1)];
      step += 1;
      const left = ctx.deadline - this.monotonic() - delay;
      if (left < 1_500) return last;
      if (!(await this.sleep(delay))) return last;
      const out = await this.readExecution(ctx, executionId, Math.min(READ_TIMEOUT, left - 500));
      if (out.status === 'UNKNOWN') return { status: 'UNKNOWN', error: '' };
      last = { status: out.status, error: out.error };
      if (out.status !== 'RUNNING') {
        if (out.status !== 'PAUSED') this.noteResult(ctx.slot, out);
        return last;
      }
      if (this.monotonic() - startedAt > FOLLOW_STEPS.at(-1)) return last;
    }
  }

  /** Follows a run in the background, spaced (FOLLOW_STEPS), for the status. */
  follow(ctx, executionId, startedAt) {
    if (this.followed.has(executionId)) return;
    while (this.followed.size >= MAX_FOLLOWED) {
      const [oldest, item] = this.followed.entries().next().value;
      this.timers.clearTimeout(item.timer);
      this.followed.delete(oldest);
      this.lose(item.slot);
    }
    const item = { ...ctx, startedAt, timer: undefined, index: -1 };
    this.followed.set(executionId, item);
    const gen = this.generation;
    const next = () => {
      // The next step after the last one used and after the time already
      // spent (a wait in the scene), never the same step twice.
      const elapsed = this.monotonic() - startedAt;
      item.index = FOLLOW_STEPS.findIndex((at, i) => i > item.index && at > elapsed);
      const step = FOLLOW_STEPS[item.index];
      if (step === undefined) {
        this.followed.delete(executionId);
        this.logger.info(`Scenario ${ctx.slot}: still running, no longer followed`);
        this.lose(ctx.slot);
        return;
      }
      item.timer = this.timers.setTimeout(async () => {
        item.timer = undefined;
        if (!this.running || gen !== this.generation || !this.followed.has(executionId)) return;
        const out = await this.readExecution(ctx, executionId);
        if (!this.running || gen !== this.generation || !this.followed.has(executionId)) return;
        if (FINAL_STATES.includes(out.status)) {
          this.followed.delete(executionId);
          this.noteResult(ctx.slot, out);
        } else if (
          out.status === 'UNKNOWN' &&
          (out.why === 'stopped' || out.why === 'token_refused')
        ) {
          this.followed.delete(executionId);
          this.lose(ctx.slot);
        } else {
          next();
        }
      }, step - elapsed);
    };
    next();
  }

  /**
   * The follow-up of a run stopped without a final state: the status says the
   * state is unknown, never "running" for ever (unless another run of the
   * same scenario is still followed).
   */
  lose(slot) {
    if (this.results[slot]?.status !== 'RUNNING') return;
    for (const item of this.followed.values()) if (item.slot === slot) return;
    this.results[slot] = { status: 'UNKNOWN', errorName: '' };
    this.publishStatus();
  }

  /** The end of a run: the status says it (the error's name only, never its text). */
  noteResult(slot, { status, errorName }) {
    this.results[slot] = { status, errorName: errorName ?? '' };
    this.logger.info(`Scenario ${slot} ended: ${status}${errorName ? ` (${errorName})` : ''}`);
    this.publishStatus();
  }

  // --- Handlers -----------------------------------------------------------------------

  /** Scene action "run_scenario": outputs, or an error for the scene log. */
  async sceneRun(fields = {}) {
    try {
      return await this.run(fields, { budget: SCENE_BUDGET });
    } catch (err) {
      if (err instanceof NotSent) {
        throw sceneError(reasonMessage(err.code, T.prefix[err.sent] ?? T.prefix.no, err.minutes));
      }
      throw err;
    }
  }

  /**
   * Button "Check the scenarios": reads the details of each scenario of the
   * configuration (never runs one). A 401 here is a refusal of the token; a
   * success lifts it, and lifts the refusal and the pause of that scenario.
   */
  async check() {
    const started = this.monotonic();
    const deadline = started + BUTTON_BUDGET;
    let config;
    try {
      config = await this.configForSend();
    } catch {
      return reasonMessage('config_unread', T.prefix.check);
    }
    if (config.issues.includes('bad_token')) return reasonMessage('bad_token', T.prefix.check);
    if (!config.token) return reasonMessage('no_token', T.prefix.check);
    if (this.isTokenRefused(config.token)) {
      // A click may try a refused token again (a read, nothing is run).
      this.logger.info('Check: the token Make refused is tried again (button)');
    }
    if (config.issues.includes('bad_zone')) return reasonMessage('bad_zone', T.prefix.check);
    const slots = SLOTS.filter((s) => config.scenarios[s]);
    const lines = [];
    for (const slot of SLOTS) {
      if (config.issues.includes(`bad_scenario_${slot}`))
        lines.push(checkLine(slot, { bad: true }));
    }
    if (!slots.length) {
      return lines.length ? joinAll(lines) : reasonMessage('no_scenario', T.prefix.check);
    }
    if (this.lastCheck !== undefined && started - this.lastCheck < CHECK_GAP) {
      return reasonMessage('too_soon', T.prefix.check);
    }
    this.lastCheck = started;
    let changed = false;
    for (const slot of slots) {
      const mono = this.monotonic();
      if (mono < this.readPause.untilMono) {
        const minutes = Math.max(1, Math.ceil((this.readPause.untilMono - mono) / 60_000));
        lines.push(checkLine(slot, { paused: minutes }));
        continue;
      }
      if (deadline - mono < READ_TIMEOUT + 500) {
        lines.push(checkLine(slot, { code: 'time' }));
        continue;
      }
      const scenarioId = config.scenarios[slot];
      const job = this.reads.then(() =>
        getScenario(
          { zone: config.zone, token: config.token, scenarioId },
          { fetchImpl: this.fetchImpl, now: this.now },
        ),
      );
      this.reads = job.catch(() => {});
      try {
        const s = await job;
        if (this.acceptToken()) changed = true;
        if (this.refused[slot]) {
          delete this.refused[slot];
          changed = true;
        }
        if (this.clientErrors[slot]) {
          this.clearClient(slot);
          changed = true;
        }
        this.readPause.streak = 0;
        lines.push(checkLine(slot, { scenario: s }));
      } catch (err) {
        if (!(err instanceof MakeError)) throw err;
        if (err.code === 'unauthorized') {
          this.refuseToken(config.token);
          changed = true;
          lines.push(checkLine(slot, { code: 'unauthorized' }));
          break;
        }
        if (err.code === 'not_found') {
          this.refused[slot] = `${config.zone}:${scenarioId}`;
          changed = true;
        }
        if (err.code === 'rate_limited' || err.code === 'server') {
          const delay = Math.min(
            PAUSE_MAX,
            Math.max(err.retryAfter ?? 0, PAUSE_MIN * 2 ** this.readPause.streak),
          );
          this.readPause.untilMono = this.monotonic() + delay;
          this.readPause.streak = Math.min(this.readPause.streak + 1, 19);
        }
        lines.push(checkLine(slot, { code: err.code }));
      }
    }
    if (changed) {
      await this.save();
      this.publishStatus();
    }
    const mono = this.monotonic();
    lines.push(
      T.check.counts({
        day: this.used(mono, DAY),
        maxDay: config.maxPerDay,
        month: this.used(mono, MONTH),
        maxMonth: config.maxPerMonth,
      }),
    );
    return joinAll(lines);
  }

  // --- Status -------------------------------------------------------------------------

  currentStatus() {
    const c = this.config;
    if (!c) return undefined;
    if (c.issues.includes('bad_token')) return { connected: false, message: T.status.bad_token };
    if (!c.token) return { connected: false, message: T.status.no_token };
    if (c.issues.includes('bad_zone')) return { connected: false, message: T.status.bad_zone };
    const bad = SLOTS.filter((slot) => c.issues.includes(`bad_scenario_${slot}`));
    if (bad.length) return { connected: false, message: T.status.bad_scenario(bad) };
    const slots = SLOTS.filter((slot) => c.scenarios[slot]);
    if (!slots.length) return { connected: false, message: T.status.no_scenario };
    if (this.isTokenRefused(c.token)) return { connected: false, message: T.status.token_refused };
    const mono = this.monotonic();
    if (this.paused(mono)) {
      const minutes = Math.max(1, Math.ceil((this.pause.untilMono - mono) / 60_000));
      return { connected: false, message: T.status.paused(minutes, this.pause.why) };
    }
    const refused = slots.filter((slot) => this.refused[slot] === this.scenarioKey(slot));
    const pausedSlots = slots.filter((s) => !refused.includes(s) && this.clientPaused(s, mono));
    const usable = slots.filter((s) => !refused.includes(s) && !pausedSlots.includes(s));
    const parts = [];
    if (usable.length) {
      parts.push(
        T.status.ready({
          slots: usable,
          day: this.used(mono, DAY),
          maxDay: c.maxPerDay,
          month: this.used(mono, MONTH),
          maxMonth: c.maxPerMonth,
        }),
      );
    }
    for (const slot of pausedSlots) {
      const minutes = Math.max(1, Math.ceil((this.clientErrors[slot].untilMono - mono) / 60_000));
      parts.push(T.status.scenario_paused(slot, minutes));
    }
    if (refused.length) parts.push(T.status.refused(refused));
    for (const slot of slots) {
      if (this.results[slot]) parts.push(T.status.result(slot, this.results[slot]));
    }
    if (!this.dataSafe()) {
      parts.push(T.status.data_unsafe(Math.max(0, SPARE_RUNS - this.spareUsed(mono))));
    }
    return { connected: usable.length > 0, message: joinAll(parts) };
  }

  /** One status at a time, the same one never twice, bounded in time. */
  publishStatus(state = this.currentStatus()) {
    if (!state || !this.running) return;
    const gen = this.generation;
    this.statusJob = this.statusJob.then(async () => {
      if (gen !== this.generation) return;
      const key = JSON.stringify(state);
      if (key === this.lastStatus) return;
      let timer;
      const late = new Promise((resolve) => {
        timer = this.timers.setTimeout(() => resolve('timeout'), STATUS_TIMEOUT);
      });
      try {
        const sent = Promise.resolve(
          this.gladys.setConnectionStatus(state.connected, state.message),
        );
        sent.catch(() => {});
        if ((await Promise.race([sent.then(() => 'ok'), late])) === 'ok') this.lastStatus = key;
        else this.logger.warn('Status not published in time');
      } catch (err) {
        this.logger.warn(`Status not published: ${err?.message ?? err}`);
      } finally {
        this.timers.clearTimeout(timer);
      }
    });
  }
}

/** Messages joined by a space. */
function joinAll(parts) {
  return parts.reduce((acc, p) => (acc ? join(acc, p) : p), undefined) ?? { en: '', fr: '' };
}
