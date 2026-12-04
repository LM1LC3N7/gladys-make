import { test } from 'node:test';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import {
  MakeError,
  cleanText,
  getExecution,
  getScenario,
  readBounded,
  request,
  retryAfterMs,
  runScenario,
} from '../src/http.js';
import { TOKEN, fetchError, json } from './helpers/app.js';

const fake = (out) => async () => {
  if (typeof out === 'string') throw fetchError(out);
  return out;
};
const call = (out) =>
  runScenario(
    { zone: 'eu1', token: TOKEN, scenarioId: '1', inputs: {} },
    { fetchImpl: fake(out), now: () => Date.parse('2026-12-04T09:00:00Z') },
  );

test('Retry-After: seconds or an HTTP date, nothing else', () => {
  const now = Date.parse('2026-12-04T09:00:00Z');
  assert.equal(retryAfterMs('120', now), 120_000);
  assert.equal(retryAfterMs('Fri, 04 Dec 2026 09:05:00 GMT', now), 300_000);
  for (const bad of [undefined, '', '-5', '1.5', '2026-12-04', 'x'.repeat(100)]) {
    assert.equal(retryAfterMs(bad, now), undefined, String(bad));
  }
});

test('a body larger than the bound is cut before being read whole', async () => {
  const declared = new Response('x', { headers: { 'content-length': '999999' } });
  await assert.rejects(readBounded(declared, 100), { code: 'too_large' });
  let pulled = 0;
  const stream = new ReadableStream({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(1000));
      if (pulled > 1000) controller.close();
    },
  });
  await assert.rejects(readBounded(new Response(stream), 5000), { code: 'too_large' });
  assert.ok(pulled < 20, `stopped early (${pulled} chunks)`);
});

test('each answer of a run says whether Make may have started it', async () => {
  for (const [out, code, sent] of [
    [json({}, 400), 'invalid', 'maybe'],
    [json({}, 401), 'unauthorized', 'maybe'],
    [json({}, 403), 'forbidden', 'maybe'],
    [json({}, 404), 'not_found', 'maybe'],
    [json({}, 422), 'invalid', 'maybe'],
    [json({}, 418), 'http', 'maybe'],
    [json({}, 429), 'rate_limited', 'maybe'],
    [json({ code: 'IM310' }, 429), 'rate_limited', 'no'],
    [json({ code: 'IM311' }, 429), 'rate_limited', 'maybe'],
    [json({}, 500), 'server', 'maybe'],
    [json({}, 503), 'server', 'maybe'],
    [new Response(null, { status: 302 }), 'redirect', 'maybe'],
    ['timeout', 'timeout', 'maybe'],
    ['ECONNRESET', 'network', 'maybe'],
    ['ENOTFOUND', 'network', 'no'],
    ['ECONNREFUSED', 'network', 'no'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'network', 'no'],
  ]) {
    await assert.rejects(call(out), (err) => {
      assert.ok(err instanceof MakeError);
      assert.equal(err.code, code, `${out.status ?? out}`);
      assert.equal(err.sent, sent, `${out.status ?? out}`);
      return true;
    });
  }
});

test('an error never carries the token nor the free text of Make', async () => {
  for (const out of [
    json({ message: 'PRIVATE text', code: 'IM005' }, 400),
    'ECONNRESET',
    'timeout',
  ]) {
    await assert.rejects(call(out), (err) => {
      const text = JSON.stringify({ ...err, m: err.message });
      assert.ok(!text.includes('PRIVATE') && !text.includes(TOKEN), text);
      return true;
    });
  }
  await assert.rejects(
    call(json({ code: 'IM005\r\nX' }, 400)),
    (err) => err.makeCode === undefined,
  );
});

test('a 2xx run: the execution id, or "" when the body does not read (still started)', async () => {
  assert.deepEqual(await call(json({ executionId: 'abc' })), { executionId: 'abc' });
  assert.deepEqual(await call(json({ executionId: '../x' })), { executionId: '' });
  assert.deepEqual(await call(new Response('ok', { status: 200 })), { executionId: '' });
  assert.deepEqual(await call(new Response('x'.repeat(70_000), { status: 200 })), {
    executionId: '',
  });
});

test('scenario details and execution status read strictly', async () => {
  const opts = (out) => ({ fetchImpl: fake(out) });
  const args = { zone: 'eu1', token: TOKEN, scenarioId: '7' };
  const s = await getScenario(
    args,
    opts(json({ scenario: { id: 7, name: 'x'.repeat(50), isActive: 'yes', dlqCount: -1 } })),
  );
  assert.equal(s.name.length, 30);
  assert.equal(s.active, undefined, 'not a boolean: unknown');
  assert.equal(s.incomplete, undefined);
  await assert.rejects(getScenario(args, opts(json({ scenario: { id: 8 } }))), {
    code: 'bad_answer',
  });
  await assert.rejects(getScenario(args, opts(json({}))), { code: 'bad_answer' });
  const e = { ...args, executionId: 'e1' };
  assert.deepEqual(await getExecution(e, opts(json({ status: 'SUCCESS', error: { name: 'X' } }))), {
    status: 'SUCCESS',
    errorName: '',
    error: '',
  });
  await assert.rejects(getExecution(e, opts(json({ status: 'DONE' }))), { code: 'bad_answer' });
  await assert.rejects(getExecution(e, opts(json({ status: 1 }))), { code: 'bad_answer' });
  const err = await getExecution(
    e,
    opts(json({ status: 'ERROR', error: { name: 'Data<Error>\n', message: 42 } })),
  );
  assert.equal(err.errorName, 'DataError');
  assert.equal(err.error, 'Data<Error>');
});

test('cleanText: no control character, the token taken out, bounded', () => {
  assert.equal(cleanText(`a\u0000b\u2028c ${TOKEN}`, 100, TOKEN), 'a b c ***');
  assert.equal(cleanText('x'.repeat(10), 5), 'xxxx…');
  assert.equal(cleanText(undefined, 5), '');
});

test('a Make that never answers: the request ends at its timeout', async (t) => {
  const server = createServer(() => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const local = `http://127.0.0.1:${server.address().port}`;
  const started = performance.now();
  await assert.rejects(
    request(
      { zone: 'eu1', token: TOKEN, path: '/scenarios/1' },
      {
        fetchImpl: (u, i) => fetch(String(u).replace('https://eu1.make.com', local), i),
        timeout: 300,
      },
    ),
    { code: 'timeout', sent: 'maybe' },
  );
  const took = performance.now() - started;
  assert.ok(took >= 250 && took < 5000, `${Math.round(took)} ms`);
});
