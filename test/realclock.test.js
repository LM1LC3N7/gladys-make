// -----------------------------------------------------------------------------
// The real clock (performance.now, setTimeout) sped up, and a real local HTTP
// server standing for the Make API: the pause after a 5xx lasts 60 s, the
// daily cap frees its run 24 hours after it, never sooner, a run followed in
// the background is read at 10, 30, 60, 120 s…; nothing leaves after stop.
// Wide margins: a timer is late under load, never early.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { App } from '../src/app.js';
import { createMemoryStore } from '../src/store.js';
import { realClock } from './helpers/clock.js';
import { TOKEN } from './helpers/app.js';

async function bench(t, { speed, status = () => 200, execution = 'SUCCESS', config }) {
  const clock = realClock({ speed });
  const requests = [];
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const run = req.url.endsWith('/run');
      requests.push({ at: clock.monotonic(), ua: req.headers['user-agent'], run, url: req.url });
      const code = run ? status(requests.filter((r) => r.run).length) : 200;
      res.writeHead(code, { 'content-type': 'application/json' });
      if (code !== 200) res.end('{}');
      else res.end(JSON.stringify(run ? { executionId: 'e1' } : { status: execution }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const gladys = createFakeGladys({
    selector: 'make',
    config: { api_token: TOKEN, scenario_1: '1', ...config },
  });
  const app = new App({
    gladys,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store: createMemoryStore(),
    fetchImpl: (url, init) =>
      fetch(String(url).replace('https://eu1.make.com', base), {
        ...init,
        signal: AbortSignal.timeout(5000),
      }),
  });
  gladys.on('connected', () => app.connected());
  t.after(async () => {
    await app.stop();
    clock.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  await gladys.connect();
  await app.idle();
  return { app, clock, requests, runs: () => requests.filter((r) => r.run) };
}

const FIELDS = { scenario: '1' };
// A wide budget: at 10,000 times real speed, one real millisecond of load is
// 10 simulated seconds, and the scene budget (25 s) would run out.
const BUDGET = 3_600_000;

/**
 * Tries a run every `step` simulated ms until one succeeds; resolves the time
 * of its DECISION (the clock read by the guards, kept in the counted entry).
 */
async function firstSuccess({ app, clock }, step, limit) {
  const start = clock.monotonic();
  while (clock.monotonic() - start < limit) {
    const out = await app.run(FIELDS, { budget: BUDGET }).catch(() => undefined);
    if (out) return app.calls.at(-1).mono;
    await clock.sleep(step);
  }
  throw new Error('never ran');
}

test('real clock: the pause after a 5xx lasts 60 s, never less', async (t) => {
  const b = await bench(t, { speed: 100, status: (n) => (n === 1 ? 503 : 200) });
  await assert.rejects(b.app.run(FIELDS, { budget: BUDGET }), { code: 'server' });
  assert.equal(b.runs().length, 1, 'the 5xx reached the server');
  const failedAt = b.app.calls[0].mono; // the 5xx stays counted: its decision time
  const at = await firstSuccess(b, 2_000, 200_000);
  const gap = at - failedAt;
  assert.ok(gap >= 60_000 && gap <= 90_000, `pause of ${Math.round(gap)} ms`);
  assert.equal(b.runs().length, 2, 'no run during the pause');
  assert.match(b.requests[0].ua, /^gladys-make\//);
});

test('real clock: the daily cap frees a run 24 hours later; nothing after stop', async (t) => {
  const b = await bench(t, { speed: 10_000, config: { max_runs_per_day: 5 } });
  for (let i = 0; i < 5; i += 1) await b.app.run(FIELDS, { budget: BUDGET });
  assert.equal(b.runs().length, 5);
  const ranAt = b.app.calls[0].mono; // the decision of the first run
  const at = await firstSuccess(b, 10 * 60_000, 30 * 60 * 60_000);
  const gap = at - ranAt;
  assert.ok(
    gap >= 24 * 60 * 60_000 && gap <= 26 * 60 * 60_000,
    `run freed after ${(gap / 3_600_000).toFixed(2)} h`,
  );
  assert.equal(b.runs().length, 6);
  await b.app.stop();
  const timers = b.clock.timersSet;
  const count = b.requests.length;
  await b.clock.sleep(2 * 60 * 60_000);
  assert.equal(b.requests.length, count, 'no request after stop');
  assert.equal(b.clock.timersSet, timers, 'no timer after stop');
});

test('real clock: a run followed in the background is read at 10, 30, 60, 120 s', async (t) => {
  const b = await bench(t, { speed: 50, execution: 'RUNNING' });
  await b.app.run(FIELDS, { budget: BUDGET });
  assert.equal(b.runs().length, 1);
  const ranAt = b.runs()[0].at;
  const deadline = performance.now() + 20_000;
  while (b.requests.filter((r) => !r.run).length < 4 && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const reads = b.requests.filter((r) => !r.run).map((r) => r.at - ranAt);
  assert.equal(reads.length, 4, `reads: ${reads.map(Math.round).join(', ')}`);
  for (const [i, expected] of [10_000, 30_000, 60_000, 120_000].entries()) {
    assert.ok(
      reads[i] >= expected - 100 && reads[i] <= expected * 1.3 + 2_000,
      `read ${i + 1} at ${Math.round(reads[i])} ms, expected ${expected}`,
    );
  }
});
