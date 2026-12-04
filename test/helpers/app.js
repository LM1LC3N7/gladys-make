// -----------------------------------------------------------------------------
// The app against the SDK's fake Gladys, a scripted Make API (after the
// official OpenAPI document, read on 2026-12-04) and a virtual clock (each
// read moves it 1 µs). No real token: the test token is built at run time.
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { App } from '../../src/app.js';
import { ACTIONS, SCENE_ACTIONS } from '../../src/constants.js';
import { createMemoryStore } from '../../src/store.js';
import { settle, testClock } from './clock.js';

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const NOW = Date.parse('2026-12-04T09:00:00Z');
/** A token of the right shape, never a real one (built, not written). */
export const TOKEN = ['SECRET', 'tok', 'aaaa', 'bbbb', 'cccc1111'].join('-');
export const TOKEN2 = ['SECRET', 'tok', 'dddd', 'eeee', 'ffff2222'].join('-');

export const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

/** A fetch failure like undici's: `code` on the cause, or a timeout. */
export function fetchError(kind) {
  if (kind === 'timeout') {
    const err = new Error('The operation was aborted due to timeout');
    err.name = 'TimeoutError';
    return err;
  }
  const err = new TypeError('fetch failed');
  err.cause = Object.assign(new Error(kind), { code: kind });
  return err;
}

/**
 * Make: `api.run(request)` answers a run, `api.execution(request)` a read of
 * an execution, `api.scenario(request)` a read of a scenario. Each returns a
 * Response, or a string naming a failure ('timeout', 'ECONNRESET'…); none =
 * the documented success.
 */
export function createApi() {
  const api = { requests: [], inFlight: 0, peak: 0, executions: 0 };
  api.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const request = {
      url: String(url),
      host: u.host,
      path: u.pathname,
      method: init.method,
      headers: init.headers ?? {},
      body: init.body ? JSON.parse(init.body) : undefined,
      init,
    };
    api.requests.push(request);
    api.inFlight += 1;
    api.peak = Math.max(api.peak, api.inFlight);
    try {
      if (!/^(eu1|eu2|us1|us2)\.make\.com$/.test(u.host)) throw fetchError('ENOTFOUND');
      if (request.headers.Authorization !== `Token ${api.token ?? TOKEN}`) {
        return json(
          { detail: 'Access denied.', message: 'User is not logged in.', code: 'IM015' },
          401,
        );
      }
      let m = /^\/api\/v2\/scenarios\/(\d+)\/run$/.exec(u.pathname);
      let out;
      if (m && init.method === 'POST') {
        api.executions += 1;
        out =
          (api.run && (await api.run(request, m[1]))) ??
          json({ executionId: `exec${String(api.executions).padStart(4, '0')}` });
      } else if ((m = /^\/api\/v2\/scenarios\/(\d+)\/executions\/([^/]+)$/.exec(u.pathname))) {
        out =
          (api.execution && (await api.execution(request, m[1], m[2]))) ??
          json({ status: 'SUCCESS', outputs: {} });
      } else if ((m = /^\/api\/v2\/scenarios\/(\d+)$/.exec(u.pathname))) {
        out =
          (api.scenario && (await api.scenario(request, m[1]))) ??
          json({
            scenario: {
              id: Number(m[1]),
              name: `Scenario ${m[1]}`,
              isActive: true,
              isPaused: false,
              isinvalid: false,
              dlqCount: 0,
            },
          });
      } else {
        out = json({ message: 'Not found', code: 'IM404' }, 404);
      }
      if (typeof out === 'string') throw fetchError(out);
      return out;
    } finally {
      api.inFlight -= 1;
    }
  };
  api.runs = () => api.requests.filter((r) => r.path.endsWith('/run'));
  api.reads = () => api.requests.filter((r) => r.method !== 'POST');
  return api;
}

export const BASE_CONFIG = { api_token: TOKEN, zone: 'eu1', scenario_1: '111', scenario_2: '222' };
export const FIELDS = { scenario: '1', inputs: '{"room":"PRIVATE-INPUT"}', wait: 'no' };

export async function setup({
  config = BASE_CONFIG,
  store = createMemoryStore(),
  now = NOW,
  start = true,
  getConfig,
  clock = testClock({ start: now }),
  api = createApi(),
} = {}) {
  const gladys = createFakeGladys({ selector: 'make', config });
  if (getConfig) gladys.getConfig = getConfig;
  const lines = [];
  const log = (...args) => lines.push(args.map(String).join(' '));
  let random = 0;
  const app = new App({
    gladys,
    logger: { info: log, warn: log, error: log, debug: log },
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store,
    fetchImpl: api.fetch,
    random: (n) => String((random += 1)).padStart(n * 2, 'a'),
  });
  gladys.onSceneAction(SCENE_ACTIONS.RUN, (fields) => app.sceneRun(fields));
  gladys.onAction(ACTIONS.CHECK, () => app.check());
  gladys.onConfigUpdated(async (c) => app.configUpdated(c));
  gladys.on('connected', () => app.connected());
  const wait = async (ms) => {
    await clock.advance(ms);
    await app.idle();
  };
  /** Time going by in small steps: a timer set after a step is still met. */
  const run = async (ms, step = 100) => {
    for (let t = 0; t < ms; t += step) await clock.advance(step);
  };
  if (start) {
    await gladys.connect();
    await wait(0);
  }
  /** The scene action, as Gladys runs it: resolves the ack. */
  const scene = (fields = FIELDS) => gladys.fake.sceneAction(SCENE_ACTIONS.RUN, fields);
  /** A scene action while the clock moves (for "wait"): resolves the ack. */
  const sceneWhile = async (fields, ms = 30 * SECOND) => {
    const ack = scene(fields);
    await run(ms, 250);
    return ack;
  };
  /** The button. */
  const button = async () => {
    const ack = gladys.fake.action(ACTIONS.CHECK, {});
    await run(2 * SECOND, 100);
    return ack;
  };
  return { app, gladys, clock, store, api, wait, run, lines, scene, sceneWhile, button };
}

/** Everything the module wrote outside the API: logs, statuses, /data. */
export function leaked({ lines, gladys, store }) {
  return [
    ...lines,
    JSON.stringify(gladys.fake.connectionStatuses),
    JSON.stringify(store.data ?? {}),
  ].join('\n');
}

/** The last status published. */
export const lastStatus = (gladys) => gladys.fake.connectionStatuses.at(-1);

export { settle };
