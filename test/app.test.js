// -----------------------------------------------------------------------------
// The app on the fake Gladys of the SDK, a scripted Make API and a virtual
// clock that moves at each read.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../src/store.js';
import { App, tokenMark } from '../src/app.js';
import { testClock } from './helpers/clock.js';
import {
  BASE_CONFIG,
  DAY,
  NOW,
  FIELDS,
  HOUR,
  MINUTE,
  SECOND,
  TOKEN,
  TOKEN2,
  json,
  lastStatus,
  leaked,
  setup,
} from './helpers/app.js';

const failed = (ack) => ack.success === false;
const message = (ack) => String(ack.error ?? ack.message ?? JSON.stringify(ack));
const ok = (ack) => assert.equal(ack.success, true, message(ack));

test('run: one POST to the zone of the account, counted and saved before it leaves', async () => {
  let savedBefore;
  const store = createMemoryStore();
  const b = await setup({ store });
  b.api.run = () => {
    savedBefore = store.data?.calls?.length;
    return json({ executionId: 'abc123' });
  };
  const ack = await b.scene();
  ok(ack);
  assert.deepEqual(ack.data.outputs, { execution_id: 'abc123', status: 'STARTED', error: '' });
  assert.equal(b.api.requests.length, 1, 'nothing read before the run');
  const [r] = b.api.requests;
  assert.equal(r.url, 'https://eu1.make.com/api/v2/scenarios/111/run');
  assert.equal(r.method, 'POST');
  assert.equal(r.init.redirect, 'manual');
  assert.match(
    r.headers['User-Agent'],
    /^gladys-make\/\d+\.\d+\.\d+ \(\+https:\/\/github\.com\/LM1LC3N7\/gladys-make\)$/,
  );
  assert.equal(r.headers.Authorization, `Token ${TOKEN}`);
  assert.equal(r.headers['Content-Type'], 'application/json');
  assert.equal(r.headers.Accept, 'application/json');
  assert.deepEqual(r.body, { responsive: false, data: { room: 'PRIVATE-INPUT' } });
  assert.equal(savedBefore, 1, 'the count is in /data before the request');
  // No inputs: no `data`; another zone, another host.
  const c = await setup({ config: { ...BASE_CONFIG, zone: 'us2' } });
  ok(await c.scene({ scenario: '2' }));
  assert.equal(c.api.requests[0].url, 'https://us2.make.com/api/v2/scenarios/222/run');
  assert.deepEqual(c.api.requests[0].body, { responsive: false });
});

test('the fields and the configuration are checked before anything leaves', async () => {
  const cases = [
    [{ scenario: '4' }, /unknown scenario choice/],
    [{ scenario: '3' }, /no scenario id for this choice/],
    [{ scenario: '1', inputs: '[1,2]' }, /not a JSON object/],
    [{ scenario: '1', inputs: 'room=kitchen' }, /not a JSON object/],
    [{ scenario: '1', inputs: JSON.stringify({ a: 'x'.repeat(9000) }) }, /larger than 8 KB/],
  ];
  const b = await setup();
  for (const [fields, why] of cases) {
    const ack = await b.scene(fields);
    assert.ok(failed(ack), JSON.stringify(fields));
    assert.match(message(ack), why);
    assert.match(message(ack), /^Nothing run on Make/);
  }
  for (const [config, why] of [
    [{ ...BASE_CONFIG, api_token: '' }, /no API token/],
    [{ ...BASE_CONFIG, api_token: 'has a space in it, sure' }, /token does not read/],
    [{ ...BASE_CONFIG, zone: 'eu9' }, /unknown zone/],
    [{ ...BASE_CONFIG, scenario_1: '12a' }, /scenario id of this choice does not read/],
  ]) {
    const c = await setup({ config });
    assert.match(message(await c.scene()), why);
    assert.equal(lastStatus(c.gladys).connected, false);
    assert.equal(c.api.requests.length, 0);
  }
  assert.equal(b.api.requests.length, 0);
});

test('nothing is called at start, on a reconnection nor on a configuration change', async () => {
  const b = await setup();
  await b.gladys.disconnect();
  await b.gladys.connect();
  await b.wait(0);
  await b.app.configUpdated({ ...BASE_CONFIG, scenario_3: '333' });
  await b.wait(HOUR);
  assert.equal(b.api.requests.length, 0);
  assert.equal(lastStatus(b.gladys).connected, true);
  assert.match(
    lastStatus(b.gladys).message.en,
    /Ready to run scenario 1, 2, 3\. .*0 of 10 over 24 hours/,
  );
});

test('the daily cap frees a run 24 hours after it, never sooner; the caps survive a restart', async () => {
  const store = createMemoryStore();
  const b = await setup({ store, config: { ...BASE_CONFIG, max_runs_per_day: 2 } });
  ok(await b.scene());
  await b.wait(HOUR);
  ok(await b.scene());
  const ack = await b.scene();
  assert.match(message(ack), /cap of runs over 24 hours/);
  await b.wait(DAY - HOUR - SECOND);
  assert.ok(failed(await b.scene()), 'one second early');
  await b.wait(2 * SECOND);
  ok(await b.scene());
  assert.equal(b.api.runs().length, 3);
  await b.app.stop();
  // A restart: the two runs of the last 24 hours are still counted.
  const c = await setup({
    store,
    now: b.clock.now(),
    config: { ...BASE_CONFIG, max_runs_per_day: 2 },
  });
  assert.match(message(await c.scene()), /24 hours/);
  // The 30-day cap.
  const d = await setup({ config: { ...BASE_CONFIG, max_runs_per_month: 2 } });
  ok(await d.scene());
  await d.wait(2 * DAY);
  ok(await d.scene());
  await d.wait(2 * DAY);
  assert.match(message(await d.scene()), /30 days/);
});

test('at most 6 runs per minute, whatever the caps', async () => {
  const b = await setup({ config: { ...BASE_CONFIG, max_runs_per_day: 100 } });
  for (let i = 0; i < 6; i += 1) ok(await b.scene());
  assert.match(message(await b.scene()), /more than 6 runs in a minute/);
  await b.wait(MINUTE);
  ok(await b.scene());
});

test('/data failing to save: only the spare budget of 2 runs per 24 hours leaves', async () => {
  const store = createMemoryStore();
  const b = await setup({ store, config: { ...BASE_CONFIG, max_runs_per_day: 100 } });
  store.failSave = true;
  ok(await b.scene());
  ok(await b.scene());
  const ack = await b.scene();
  assert.match(message(ack), /spare budget \(2 runs per 24 hours\) is used/);
  assert.equal(b.api.runs().length, 2);
  assert.match(lastStatus(b.gladys).message.en, /0 run\(s\) left of the spare budget/);
  store.failSave = false;
  ok(await b.scene());
  assert.equal(store.data.calls.length, 3, 'the spare runs are saved once /data works');
  store.failSave = true;
  assert.ok(failed(await b.scene()), 'the spare budget is spent for 24 hours');
  await b.wait(DAY);
  ok(await b.scene());
});

test('/data unreadable or too slow: spare budget, never overwritten, read again every 10 s', async () => {
  const broken = createMemoryStore({ calls: [] });
  broken.unreadable = true;
  const b = await setup({ store: broken });
  ok(await b.scene());
  ok(await b.scene());
  assert.match(message(await b.scene()), /spare budget/);
  assert.equal(broken.saves, 0, 'never overwritten');
  assert.equal(lastStatus(b.gladys).connected, true);
  assert.match(lastStatus(b.gladys).message.en, /cannot keep the count/);
  broken.unreadable = false;
  await b.wait(10 * SECOND + 10);
  ok(await b.scene());
  assert.equal(broken.data.calls.length, 3, 'the runs of the spare budget are kept');

  // A read that hangs: the first run waits 3 s at most, then the spare budget.
  const slow = createMemoryStore();
  slow.load = () => new Promise(() => {});
  const c = await setup({ store: slow, start: false });
  await c.gladys.connect();
  const ack = c.scene();
  await c.run(4 * SECOND);
  ok(await ack);
  ok(await c.scene());
  assert.match(message(await c.scene()), /spare budget/);
  assert.equal(slow.saves, 0);
});

test('a run that may have started is counted and never tried again', async () => {
  for (const kind of ['timeout', 'ECONNRESET', 'UND_ERR_SOCKET']) {
    const b = await setup();
    b.api.run = () => kind;
    const ack = await b.scene();
    assert.match(message(ack), /without a clear answer/, kind);
    assert.equal(b.api.runs().length, 1, `${kind}: one try`);
    assert.equal(b.store.data.calls.length, 1, `${kind}: counted`);
    assert.equal(lastStatus(b.gladys).connected, true, `${kind}: no pause`);
  }
  for (const kind of ['ENOTFOUND', 'ECONNREFUSED']) {
    const b = await setup();
    b.api.run = () => kind;
    const ack = await b.scene();
    assert.match(message(ack), /Nothing run on Make: network error/, kind);
    assert.equal(b.store.data.calls.length, 0, `${kind}: given back`);
  }
  // A 2xx whose body does not read: started, counted.
  const c = await setup();
  c.api.run = () => new Response('<html>', { status: 200 });
  const ack = await c.scene();
  ok(ack);
  assert.equal(ack.data.outputs.execution_id, '');
  assert.equal(c.store.data.calls.length, 1);
});

test('4xx: counted (not documented as "not run"), never tried again; the third pauses the scenario alone', async () => {
  for (const status of [400, 403, 422, 413, 301]) {
    const b = await setup({ config: { ...BASE_CONFIG, max_runs_per_day: 100 } });
    b.api.run = () => json({ message: 'nope', code: 'IM005' }, status);
    const ack = await b.scene();
    assert.match(message(ack), /Make refused the run \(counted all the same/, String(status));
    assert.equal(b.store.data.calls.length, 1, `${status}: counted`);
    assert.equal(b.api.runs().length, 1);
    assert.doesNotMatch(leaked(b), /nope/, 'the text of Make is never shown');
  }
  const b = await setup({ config: { ...BASE_CONFIG, max_runs_per_day: 100 } });
  b.api.run = (r, id) => (id === '111' ? json({}, 400) : undefined);
  for (let i = 0; i < 3; i += 1) assert.ok(failed(await b.scene()));
  assert.match(message(await b.scene()), /this scenario is paused.*about 1 min/);
  ok(await b.scene({ scenario: '2' }));
  assert.match(lastStatus(b.gladys).message.en, /Scenario 1: paused about 1 min/);
  assert.equal(lastStatus(b.gladys).connected, true, 'scenario 2 still runs');
  assert.equal(b.api.runs().length, 4);
  await b.wait(MINUTE + SECOND);
  assert.ok(failed(await b.scene()), 'tried again after the pause');
  assert.match(message(await b.scene()), /paused.*about 2 min/, 'doubled');
  // Saving the configuration lifts it.
  b.app.configUpdated(BASE_CONFIG);
  b.api.run = undefined;
  ok(await b.scene());
});

test('429: IM310 given back (documented "not started"), any other 429 counted; a pause kept across a restart', async () => {
  const store = createMemoryStore();
  const b = await setup({ store });
  b.api.run = () => json({ code: 'IM310', message: 'paused' }, 429, { 'retry-after': '120' });
  let ack = await b.scene();
  assert.match(message(ack), /^Nothing run on Make: Make answered 429/);
  assert.equal(store.data.calls.length, 0, 'given back');
  b.api.run = undefined;
  ack = await b.scene();
  assert.match(message(ack), /paused after a 429 of Make \(about 2 min left\)/);
  assert.equal(b.api.runs().length, 1);
  assert.match(lastStatus(b.gladys).message.en, /limit of operations or credits.*about 2 min/);
  await b.app.stop();
  const c = await setup({ store, now: b.clock.now() });
  assert.match(message(await c.scene()), /paused after a 429/);
  await c.wait(2 * MINUTE);
  ok(await c.scene());
  // Without IM310: may have run, counted; a Retry-After of a week is bounded to 6 h.
  const d = await setup();
  d.api.run = () => json({}, 429, { 'retry-after': String(7 * 24 * 3600) });
  assert.match(message(await d.scene()), /without a clear answer/);
  assert.equal(d.store.data.calls.length, 1);
  await d.wait(6 * HOUR - MINUTE);
  assert.ok(failed(await d.scene()));
  await d.wait(2 * MINUTE);
  d.api.run = undefined;
  ok(await d.scene());
});

test('5xx: counted (may have run), a pause of 60 s doubled on repeat', async () => {
  const b = await setup({ config: { ...BASE_CONFIG, max_runs_per_day: 100 } });
  b.api.run = () => json({}, 503);
  assert.match(message(await b.scene()), /without a clear answer.*5xx/);
  assert.equal(b.store.data.calls.length, 1);
  assert.match(message(await b.scene()), /paused after a 5xx.*1 min/);
  await b.wait(MINUTE + SECOND);
  assert.ok(failed(await b.scene()));
  assert.match(message(await b.scene()), /about 2 min/);
  await b.wait(2 * MINUTE + SECOND);
  b.api.run = undefined;
  ok(await b.scene());
  assert.equal(b.api.runs().length, 3);
});

test('401 on a run: the token is refused, kept as two 8-bit marks, a new token always tried', async () => {
  const store = createMemoryStore();
  const b = await setup({ store });
  b.api.token = TOKEN2;
  let ack = await b.scene();
  assert.match(message(ack), /Make refused the run.*refused the API token \(401\)/);
  ack = await b.scene();
  assert.match(message(ack), /^Nothing run on Make: Make refused this API token/);
  assert.equal(b.api.runs().length, 1, 'never used again by a scene');
  assert.match(lastStatus(b.gladys).message.en, /Make refused the API token/);
  assert.equal(lastStatus(b.gladys).connected, false);
  const marks = store.data.token;
  assert.match(marks.a, /^[0-9a-f]{2}$/);
  assert.match(marks.b, /^[0-9a-f]{2}$/);
  assert.equal(JSON.stringify(store.data).includes(TOKEN), false);
  await b.app.stop();
  // A restart with the same token: still refused, without a request.
  const c = await setup({ store, now: b.clock.now() });
  c.api.token = TOKEN2;
  assert.match(message(await c.scene()), /refused this API token/);
  assert.equal(c.api.requests.length, 0);
  // A new token typed: tried at once, its success lifts the refusal.
  c.app.configUpdated({ ...BASE_CONFIG, api_token: TOKEN2 });
  ok(await c.scene());
  assert.equal(store.data.token, undefined);
  // A restart with another token than the refused one is tried.
  const d = await setup({
    store: createMemoryStore({ calls: [], salt: 'a'.repeat(32), token: { a: '00', b: '00' } }),
  });
  ok(await d.scene());
});

test('a new token is always tried, even when its two marks match the refused one', async () => {
  const salt = 'b'.repeat(32);
  const marks = { a: tokenMark(salt, 'a', TOKEN), b: tokenMark(salt, 'b', TOKEN) };
  let twin;
  for (let i = 0; i < 2_000_000 && !twin; i += 1) {
    const candidate = `${TOKEN2}-${i}`;
    if (
      tokenMark(salt, 'a', candidate) === marks.a &&
      tokenMark(salt, 'b', candidate) === marks.b
    ) {
      twin = candidate;
    }
  }
  assert.ok(twin, 'a token sharing both marks within 2,000,000 tries');
  // Refused during this run: the token itself is compared, in memory.
  const app = new App({ gladys: {}, store: createMemoryStore() });
  app.salt = salt;
  app.refuseToken(TOKEN);
  assert.equal(app.isTokenRefused(TOKEN), true);
  assert.equal(app.isTokenRefused(twin), false, 'a twin is tried during the run');
  // From /data alone (a restart), both marks decide (1 in 65,536 by chance).
  const restarted = new App({ gladys: {}, store: createMemoryStore() });
  restarted.salt = salt;
  restarted.tokenRefusal = { ...marks };
  assert.equal(restarted.isTokenRefused(twin), true);
  assert.equal(restarted.isTokenRefused(TOKEN2), false);
  // In the app: typing the twin during the run lifts the refusal.
  const b = await setup({ store: createMemoryStore({ calls: [], salt, token: marks }) });
  assert.match(message(await b.scene()), /refused this API token/);
  b.api.token = twin;
  b.app.configUpdated({ ...BASE_CONFIG, api_token: twin });
  ok(await b.scene());
});

test('404 on a run: the scenario is refused for scenes, kept in /data, lifted by a new id or the button', async () => {
  const store = createMemoryStore();
  const b = await setup({ store, config: { ...BASE_CONFIG, max_runs_per_day: 100 } });
  b.api.run = (r, id) => (id === '111' ? json({ code: 'IM404' }, 404) : undefined);
  assert.match(message(await b.scene()), /knows no such scenario in this zone/);
  assert.match(message(await b.scene()), /knew no such scenario.*at the last run/);
  ok(await b.scene({ scenario: '2' }));
  assert.equal(store.data.refused['1'], 'eu1:111');
  assert.match(lastStatus(b.gladys).message.en, /Scenario 1: Make knows no such scenario/);
  // The button finds it: lifted.
  b.api.run = undefined;
  const ack = await b.button();
  assert.match(ack.data.message.en, /Scenario 1 "Scenario 111": found, active/);
  ok(await b.scene());
  // A new id typed lifts it too.
  b.api.run = () => json({}, 404);
  assert.ok(failed(await b.scene()));
  b.app.configUpdated({ ...BASE_CONFIG, scenario_1: '999' });
  b.api.run = undefined;
  ok(await b.scene());
  assert.equal(b.api.runs().at(-1).path, '/api/v2/scenarios/999/run');
});

test('wait: the result of a run that ends within the budget, its error cleaned', async () => {
  const b = await setup();
  let reads = 0;
  b.api.execution = () => {
    reads += 1;
    return reads < 3
      ? json({ status: 'RUNNING' })
      : json({
          status: 'ERROR',
          error: {
            name: 'DataError',
            message: `Bad\u0000 value\n${TOKEN} ${'x'.repeat(400)}`,
            causeModule: { name: 'http:ActionSendData', appName: 'http' },
          },
        });
  };
  const ack = await b.sceneWhile({ ...FIELDS, wait: 'yes' });
  ok(ack);
  const out = ack.data.outputs;
  assert.equal(out.status, 'ERROR');
  assert.equal(out.execution_id, 'exec0001');
  assert.ok(out.error.startsWith('DataError - Bad value ***'));
  assert.ok(out.error.length <= 300);
  assert.equal(out.error.includes(TOKEN), false);
  assert.equal(reads, 3);
  const at = b.api.reads().map((r) => r.path);
  assert.deepEqual(at, Array(3).fill('/api/v2/scenarios/111/executions/exec0001'));
  assert.match(lastStatus(b.gladys).message.en, /Scenario 1, last run: error \(DataError\)\./);
  assert.equal(leaked(b).includes('Bad value'), false, 'the error text stays in the scene');
  // A success.
  b.api.execution = undefined;
  const good = await b.sceneWhile({ ...FIELDS, wait: 'yes' });
  assert.deepEqual(good.data.outputs, { execution_id: 'exec0002', status: 'SUCCESS', error: '' });
});

test('wait: still running at the end of the budget, then followed in the background', async () => {
  const b = await setup();
  let done = false;
  b.api.execution = () =>
    json(done ? { status: 'WARNING', error: { name: 'Warn' } } : { status: 'RUNNING' });
  const ack = await b.sceneWhile({ ...FIELDS, wait: 'yes' }, 25 * SECOND);
  ok(ack);
  assert.equal(ack.data.outputs.status, 'RUNNING');
  const inScene = b.api.reads().length;
  assert.ok(inScene >= 3 && inScene <= 6, `${inScene} reads within the budget`);
  assert.match(lastStatus(b.gladys).message.en, /last run: running/);
  done = true;
  await b.run(40 * SECOND, 1000);
  assert.match(lastStatus(b.gladys).message.en, /last run: warning \(Warn\)/);
  const after = b.api.reads().length;
  await b.run(HOUR, 10_000);
  assert.equal(b.api.reads().length, after, 'no read once it ended');
});

test('a run followed in the background: spaced reads, about 18 min at most, never after stop', async () => {
  const b = await setup();
  b.api.execution = () => json({ status: 'RUNNING' });
  ok(await b.scene());
  const times = [];
  const start = b.clock.elapsed;
  const count = () => b.api.reads().length;
  for (let s = 0; s < 25 * 60; s += 1) {
    const before = count();
    await b.clock.advance(SECOND);
    if (count() > before) times.push(Math.round((b.clock.elapsed - start) / SECOND));
  }
  assert.deepEqual(times, [10, 30, 60, 120, 300, 600]);
  assert.match(lastStatus(b.gladys).message.en, /last run: follow-up stopped, state unknown/);
  // stop(): the follow-up timers go, nothing is read after.
  ok(await b.scene());
  assert.ok(b.clock.pending > 0, 'a follow-up timer is armed');
  await b.app.stop();
  assert.equal(b.clock.pending, 0, 'no timer outlives stop()');
  const before = count();
  await b.run(HOUR, 10_000);
  assert.equal(count(), before);
});

test('a follow-up timer firing a little early never reads the same step twice', async () => {
  const clock = testClock({ start: NOW });
  // Timers 5 ms early against the monotonic clock, as a real loaded machine may do.
  const early = {
    ...clock.timers,
    setTimeout: (fn, ms) => clock.timers.setTimeout(fn, Math.max(0, ms - 5)),
  };
  const b = await setup({ clock: { ...clock, timers: early } });
  b.api.execution = () => json({ status: 'RUNNING' });
  ok(await b.scene());
  await b.run(15 * MINUTE, 1000);
  assert.equal(b.api.reads().length, 6, 'one read per step, 10 s to 10 min');
});

test('an execution read refused (401/403/404/5xx) is not a refusal of the token', async () => {
  for (const status of [401, 403, 404, 500]) {
    const b = await setup();
    b.api.execution = () => json({}, status);
    const ack = await b.sceneWhile({ ...FIELDS, wait: 'yes' }, 5 * SECOND);
    ok(ack);
    assert.equal(ack.data.outputs.status, 'UNKNOWN', String(status));
    ok(await b.scene());
    assert.equal(b.app.tokenRefusal, undefined, String(status));
    assert.equal(lastStatus(b.gladys).connected, true);
  }
  // A 429 on reads pauses the reads, never the runs.
  const b = await setup();
  b.api.execution = () => json({}, 429, { 'retry-after': '600' });
  await b.sceneWhile({ ...FIELDS, wait: 'yes' }, 5 * SECOND);
  const reads = b.api.reads().length;
  ok(await b.sceneWhile({ ...FIELDS, wait: 'yes' }, 5 * SECOND));
  assert.equal(b.api.reads().length, reads, 'reads paused 10 min');
  assert.equal(b.api.runs().length, 2);
});

test('the button reads each scenario, never runs one; 401 refuses the token, a success lifts it', async () => {
  const b = await setup({ config: { ...BASE_CONFIG, scenario_3: '333' } });
  b.api.scenario = (r, id) => {
    if (id === '111') {
      return json({
        scenario: {
          id: 111,
          name: `A very long scenario name\u0007 over thirty characters ${TOKEN}`,
          isActive: false,
          isPaused: true,
          isinvalid: true,
          dlqCount: 4,
        },
      });
    }
    if (id === '222') return json({ code: 'IM404' }, 404);
    return json({}, 403);
  };
  let ack = await b.button();
  const text = ack.data.message.en;
  assert.match(
    text,
    /Scenario 1 "A very long scenario name ove…": found, inactive: Make refuses to run it, paused by Make, invalid \(fix it in Make\), 4 incomplete execution\(s\)\./,
  );
  assert.match(text, /Scenario 2: Make knows no such scenario in this zone \(404\)\./);
  assert.match(text, /Scenario 3: Make answered 403/);
  assert.match(text, /Runs counted: 0 of 10 over 24 hours/);
  assert.match(ack.data.message.fr, /Scénario 1 .*trouvé, inactif/);
  assert.equal(b.api.runs().length, 0);
  assert.equal(b.app.tokenRefusal, undefined, '403 is not a refusal of the token');
  assert.equal(text.includes(TOKEN), false);
  // 401: refused; scenes stop; the button may try again and lifts it.
  b.api.token = TOKEN2;
  await b.wait(10 * SECOND);
  ack = await b.button();
  assert.match(ack.data.message.en, /Make refused the API token \(401\)/);
  assert.equal(b.api.reads().length, 4, 'stops at the first 401');
  assert.match(message(await b.scene({ scenario: '3' })), /refused this API token/);
  b.api.token = TOKEN;
  await b.wait(10 * SECOND);
  ack = await b.button();
  assert.match(ack.data.message.en, /Scenario 1/);
  ok(await b.scene({ scenario: '3' }));
});

test('the button: no token, no scenario, a read pause', async () => {
  let b = await setup({ config: { zone: 'eu1' } });
  assert.match((await b.button()).data.message.en, /^Check: no API token/);
  b = await setup({ config: { api_token: TOKEN } });
  assert.match((await b.button()).data.message.en, /^Check: no scenario id/);
  b = await setup();
  b.api.scenario = () => json({}, 429, { 'retry-after': '300' });
  await b.button();
  b.api.scenario = undefined;
  await b.wait(10 * SECOND);
  const ack = await b.button();
  assert.match(ack.data.message.en, /not read, Make asked to wait \(about 5 min\)/);
  assert.equal(b.api.reads().length, 1);
});

test('getConfig failing in connected: spaced retries without end, then the runs work', async () => {
  let fails = 2;
  let sdkRead = true;
  const b = await setup({
    start: false,
    getConfig: async () => {
      // The first read of each connect() is the SDK's own.
      if (sdkRead) {
        sdkRead = false;
        return BASE_CONFIG;
      }
      if (fails > 0) {
        fails -= 1;
        throw new Error('boom');
      }
      return BASE_CONFIG;
    },
  });
  await b.gladys.connect();
  await b.wait(0);
  assert.match(lastStatus(b.gladys).message.en, /could not be read.*5 s/);
  await b.wait(5 * SECOND);
  assert.match(lastStatus(b.gladys).message.en, /could not be read.*10 s/);
  await b.wait(10 * SECOND);
  assert.equal(lastStatus(b.gladys).connected, true);
  ok(await b.scene());
  fails = 1;
  sdkRead = true;
  await b.gladys.disconnect();
  await b.gladys.connect();
  await b.wait(0);
  ok(await b.scene());
  assert.equal(b.api.runs().length, 2);
});

test('one run at a time; 5 slow runs all leave; the queue is bounded; a late one sends nothing', async () => {
  const b = await setup({ config: { ...BASE_CONFIG, max_runs_per_day: 100 } });
  b.api.run = () =>
    new Promise((resolve) =>
      b.clock.timers.setTimeout(() => resolve(json({ executionId: 'e' })), 900),
    );
  const acks = Array.from({ length: 5 }, (_, i) => b.scene({ scenario: i % 2 ? '2' : '1' }));
  await b.run(10 * SECOND);
  for (const ack of await Promise.all(acks)) ok(ack);
  assert.equal(b.api.peak, 1);
  assert.equal(b.api.runs().length, 5);
  await b.wait(MINUTE);
  const many = Array.from({ length: 11 }, () => b.app.run(FIELDS).catch((err) => err.code));
  await b.run(30 * SECOND);
  assert.ok((await Promise.all(many)).includes('queue_full'));

  const c = await setup({ config: { ...BASE_CONFIG, max_runs_per_day: 100 } });
  c.api.run = () =>
    new Promise((resolve) =>
      c.clock.timers.setTimeout(() => resolve(json({ executionId: 'e' })), 9_000),
    );
  const late = Array.from({ length: 3 }, () => c.scene());
  await c.run(40 * SECOND);
  const out = await Promise.all(late);
  ok(out[0]);
  ok(out[1]);
  assert.match(message(out[2]), /no time left/);
  assert.equal(c.api.runs().length, 2);
  assert.equal(c.store.data.calls.length, 2, 'the late one is not counted');
  assert.equal(c.store.saves, 4, 'the late one is refused before its count is saved');
});

test('a configuration changed while a run waits its turn: nothing sent with the old one', async () => {
  const b = await setup({ config: { ...BASE_CONFIG, max_runs_per_day: 100 } });
  b.api.run = () =>
    new Promise((resolve) =>
      b.clock.timers.setTimeout(() => resolve(json({ executionId: 'e' })), 2_000),
    );
  const first = b.scene();
  const second = b.scene();
  await b.run(500);
  b.app.configUpdated({ ...BASE_CONFIG, scenario_1: '555' });
  await b.run(5 * SECOND);
  ok(await first);
  assert.match(message(await second), /configuration changed/);
  assert.equal(b.api.runs().length, 1);
});

test('stop(): a scene waiting for its result is woken, nothing leaves after', async () => {
  const b = await setup();
  b.api.execution = () => json({ status: 'RUNNING' });
  const ack = b.scene({ ...FIELDS, wait: 'yes' });
  await b.run(500);
  await b.app.stop();
  ok(await ack);
  const count = b.api.requests.length;
  await b.run(HOUR, 10_000);
  assert.equal(b.api.requests.length, count);
  assert.match(message(await b.scene()), /integration stopped|configuration/);
  assert.equal(b.api.requests.length, count);
  assert.equal(b.clock.pending, 0);
});

test('nothing secret in the logs, the statuses nor /data', async () => {
  const b = await setup();
  b.api.execution = () => json({ status: 'ERROR', error: { name: 'E', message: 'PRIVATE-ERROR' } });
  await b.sceneWhile({ ...FIELDS, wait: 'yes' });
  b.api.run = () => 'timeout';
  await b.scene();
  b.api.run = () => json({}, 401);
  await b.scene();
  await b.wait(10 * SECOND);
  await b.button();
  b.store.failSave = true;
  await b.scene({ scenario: '2' });
  const all = leaked(b);
  for (const secret of [TOKEN, 'PRIVATE-INPUT', 'PRIVATE-ERROR']) {
    assert.equal(all.includes(secret), false, secret);
  }
});

test('runs up to 30 days old read back from /data still count for the 30-day cap', async () => {
  const store = createMemoryStore({ calls: [{ wall: NOW - 10 * DAY, n: 1 }] });
  const b = await setup({ store, config: { ...BASE_CONFIG, max_runs_per_month: 1 } });
  assert.match(message(await b.scene()), /30 days/);
  await b.wait(20 * DAY);
  ok(await b.scene());
});

test('/data not readable: the guard refuses past the spare budget before counting', async () => {
  const broken = createMemoryStore();
  broken.unreadable = true;
  const b = await setup({ store: broken });
  ok(await b.scene());
  ok(await b.scene());
  const ctx = {
    deadline: b.clock.monotonic() + MINUTE,
    gen: b.app.generation,
    slot: '1',
    scenarioId: '111',
    zone: 'eu1',
    token: TOKEN,
  };
  assert.equal(b.app.blocked(ctx, b.clock.monotonic()), 'data_unsafe');
});

test('a token read back from /data is refused only when BOTH marks match', async () => {
  const salt = 'c'.repeat(32);
  const marks = { a: tokenMark(salt, 'a', TOKEN), b: tokenMark(salt, 'b', TOKEN) };
  let half;
  for (let i = 0; i < 100_000 && !half; i += 1) {
    const candidate = `${TOKEN2}-${i}`;
    if (
      tokenMark(salt, 'a', candidate) === marks.a &&
      tokenMark(salt, 'b', candidate) !== marks.b
    ) {
      half = candidate;
    }
  }
  assert.ok(half, 'a token sharing the first mark only within 100,000 tries');
  const b = await setup({
    store: createMemoryStore({ calls: [], salt, token: marks }),
    config: { ...BASE_CONFIG, api_token: half },
  });
  b.api.token = half;
  ok(await b.scene());
});

test('a pause read back from /data is bounded; a future date never lasts longer than 6 h', async () => {
  const store = createMemoryStore({
    pause: { until: Date.parse('2027-01-01T00:00:00Z'), why: 'server', streak: 3 },
    calls: [
      { wall: Date.parse('2026-12-03T10:00:00Z'), n: 1 },
      { wall: 'x', n: 1 },
      { wall: 1, n: -1 },
    ],
    client: { 1: { count: 5, until: Date.parse('2027-01-01T00:00:00Z') } },
    refused: { 2: 'eu1:222', 3: '../../etc' },
  });
  const b = await setup({ store });
  assert.match(lastStatus(b.gladys).message.en, /Make is failing.*about 360 min/);
  await b.wait(6 * HOUR + SECOND);
  assert.match(lastStatus(b.gladys).message.en, /2 of 10 over 24 hours, 3 of 200 over 30 days/);
  assert.match(message(await b.scene({ scenario: '2' })), /knew no such scenario/);
  ok(await b.scene());
  assert.equal(b.store.data.refused['3'], undefined);
});

// --- Review r1 corrections ------------------------------------------------------

test('I1: a /data that is valid JSON but not ours counts as unreadable: spare budget only', async () => {
  const cap3 = { ...BASE_CONFIG, max_runs_per_day: 3 };
  for (const content of [{}, { calls: 'garbage' }, { calls: {} }, { calls: [], sent: 'x' }]) {
    const store = createMemoryStore(content);
    const b = await setup({ store, config: cap3 });
    ok(await b.scene());
    ok(await b.scene());
    assert.match(message(await b.scene()), /spare budget/, JSON.stringify(content));
    assert.equal(b.api.runs().length, 2);
    assert.equal(store.saves, 0, 'never overwritten');
    assert.match(lastStatus(b.gladys).message.en, /cannot keep the count.*0 run\(s\) left/);
  }
  // A missing file is the only legitimate empty state.
  const b = await setup({ config: cap3 });
  for (let i = 0; i < 3; i += 1) ok(await b.scene());
  assert.equal(b.store.data.calls.length, 3);
});

test('I1: an entry of calls that does not read counts for one run now, never ignored', async () => {
  const store = createMemoryStore({ calls: [{ wall: 'x', n: 1 }, null, { wall: 5, n: -2 }] });
  const b = await setup({ store, config: { ...BASE_CONFIG, max_runs_per_day: 4 } });
  assert.match(lastStatus(b.gladys).message.en, /3 of 4 over 24 hours/);
  ok(await b.scene());
  assert.match(message(await b.scene()), /cap of runs over 24 hours/);
});

test('M1: the status says the spare budget is given back at each start', async () => {
  const broken = createMemoryStore();
  broken.unreadable = true;
  const b = await setup({ store: broken });
  assert.match(lastStatus(b.gladys).message.en, /2 per module start and per 24 hours/);
  assert.match(lastStatus(b.gladys).message.fr, /2 par démarrage du module et par 24 heures/);
});

test('M2: the last minute (6 runs) survives a restart', async () => {
  const store = createMemoryStore();
  const cfg = { ...BASE_CONFIG, max_runs_per_day: 100 };
  const b = await setup({ store, config: cfg });
  for (let i = 0; i < 6; i += 1) ok(await b.scene());
  await b.app.stop();
  const c = await setup({ store, config: cfg, now: b.clock.now() });
  assert.match(message(await c.scene()), /more than 6 runs in a minute/);
  assert.equal(c.api.runs().length, 0);
  await c.wait(MINUTE + SECOND);
  ok(await c.scene());
});

test('M2: the pause of a scenario after 3 refusals survives a restart, and the count goes on', async () => {
  const store = createMemoryStore();
  const cfg = { ...BASE_CONFIG, max_runs_per_day: 100 };
  const b = await setup({ store, config: cfg });
  b.api.run = () => json({}, 400);
  for (let i = 0; i < 3; i += 1) assert.ok(failed(await b.scene()));
  await b.app.stop();
  const c = await setup({ store, config: cfg, now: b.clock.now() });
  c.api.run = () => json({}, 400);
  assert.match(message(await c.scene()), /this scenario is paused/);
  assert.equal(c.api.runs().length, 0);
  await c.wait(MINUTE + SECOND);
  assert.match(message(await c.scene()), /Make refused the run/);
  assert.match(message(await c.scene()), /paused.*about 2 min/, 'the 4th refusal doubles it');
});

test('M2: at most 5 runs are followed; the oldest is dropped with its timer', async () => {
  const b = await setup({ config: { ...BASE_CONFIG, max_runs_per_day: 100 } });
  b.api.execution = () => json({ status: 'RUNNING' });
  for (let i = 0; i < 6; i += 1) ok(await b.scene());
  assert.equal(b.app.followed.size, 5);
  assert.equal(b.app.followed.has('exec0001'), false, 'the oldest is dropped');
  const before = b.api.reads().length;
  await b.run(11 * SECOND, 500);
  assert.equal(
    b.api.reads().length - before,
    5,
    'one read per followed run, none for the dropped one',
  );
});

test('M3: a follow-up that stops without a final state says so', async () => {
  // Never ends: the six steps used.
  let b = await setup();
  b.api.execution = () => json({ status: 'RUNNING' });
  ok(await b.scene());
  await b.run(20 * MINUTE, 1000);
  assert.equal(b.app.followed.size, 0);
  assert.match(
    lastStatus(b.gladys).message.en,
    /Scenario 1, last run: follow-up stopped, state unknown\./,
  );
  assert.match(lastStatus(b.gladys).message.fr, /suivi arrêté, état inconnu/);
  // No execution id in the answer.
  b = await setup();
  b.api.run = () => new Response('<html>', { status: 200 });
  ok(await b.scene());
  await b.wait(0);
  assert.match(lastStatus(b.gladys).message.en, /last run: follow-up stopped, state unknown/);
  // The zone changes under a followed run.
  b = await setup();
  b.api.execution = () => json({ status: 'RUNNING' });
  ok(await b.scene());
  assert.match(lastStatus(b.gladys).message.en, /last run: running/);
  await b.app.configUpdated({ ...BASE_CONFIG, zone: 'us1' });
  await b.wait(0);
  assert.match(lastStatus(b.gladys).message.en, /last run: follow-up stopped, state unknown/);
  // Dropped as the oldest of six: the slot is still followed by the others, still running.
  b = await setup({ config: { ...BASE_CONFIG, max_runs_per_day: 100 } });
  b.api.execution = () => json({ status: 'RUNNING' });
  for (let i = 0; i < 6; i += 1) ok(await b.scene());
  assert.match(lastStatus(b.gladys).message.en, /last run: running/);
});

test('M4: a 403 pauses every scenario from the first refusal; other 4xx count per scenario', async () => {
  const b = await setup({ config: { ...BASE_CONFIG, scenario_3: '333', max_runs_per_day: 100 } });
  b.api.run = () => json({ code: 'IM005' }, 403);
  assert.ok(failed(await b.scene()));
  for (const scenario of ['1', '2', '3']) {
    assert.match(message(await b.scene({ scenario })), /this scenario is paused/, scenario);
  }
  assert.equal(b.api.runs().length, 1, 'one request, one 403, all paused');
  assert.equal(lastStatus(b.gladys).connected, false);
  // A 400 pauses only its scenario, after three.
  const c = await setup({ config: { ...BASE_CONFIG, max_runs_per_day: 100 } });
  c.api.run = () => json({}, 400);
  assert.ok(failed(await c.scene()));
  assert.ok(failed(await c.scene({ scenario: '2' })));
  assert.match(
    message(await c.scene()),
    /Make refused the run/,
    'only one 400 so far for scenario 1',
  );
});

test('M5: the button reads at most once per 10 seconds; a follow-up never reads with a refused token', async () => {
  const b = await setup();
  await b.button();
  const reads = b.api.reads().length;
  assert.equal(reads, 2);
  const ack = await b.button();
  assert.match(ack.data.message.en, /^Check: one check every 10 seconds/);
  assert.equal(b.api.reads().length, reads, 'no read');
  await b.wait(10 * SECOND);
  await b.button();
  assert.equal(b.api.reads().length, 2 * reads);
  // A run followed while the token gets refused: no more reads.
  const c = await setup();
  c.api.execution = () => json({ status: 'RUNNING' });
  ok(await c.scene());
  c.app.refuseToken(TOKEN);
  await c.run(15 * MINUTE, 1000);
  assert.equal(c.api.reads().length, 0);
  assert.equal(c.app.followed.size, 0);
  assert.match(lastStatus(c.gladys).message.en, /refused/);
});
