// -----------------------------------------------------------------------------
// The only network code: the Make API v2 of the zone of the account, with a
// timeout, the module's User-Agent, `Accept: application/json`, the token in
// `Authorization: Token …` (as the API documents it), no redirect followed,
// and an answer read up to a bound.
//
// A run (POST /scenarios/{id}/run) that fails says whether Make may have
// started the scenario (`sent`):
//   - 'no'    : nothing was started for sure: a name or connection refused
//               before the request left, or a 429 with the code IM310 (the
//               API documents it: "no execution was started");
//   - 'maybe' : everything else (a timeout, a connection cut, a 5xx, any
//               other answer the documentation does not describe as "not
//               run"). Such a run is counted and never tried again.
// No message here ever holds the token, the inputs, nor what Make answered
// word for word (only its error code, checked against a strict form).
// -----------------------------------------------------------------------------

import {
  ERROR_MAX,
  EXECUTION_ID,
  HTTP_TIMEOUT,
  MAX_ANSWER_BYTES,
  MAX_ERROR_BYTES,
  NAME_MAX,
  READ_TIMEOUT,
  USER_AGENT,
  apiBase,
} from './constants.js';

export class MakeError extends Error {
  /**
   * `code`: 'unauthorized' (401), 'forbidden' (403), 'not_found' (404),
   * 'invalid' (400, 422), 'rate_limited' (429), 'server' (5xx), 'http'
   * (other status), 'redirect', 'timeout', 'network', 'too_large', 'bad_answer'.
   * `makeCode`: the code of the error body when it reads (IM310…).
   */
  constructor(code, { status, sent = 'maybe', retryAfter, makeCode } = {}) {
    super(status ? `Make answered ${status} (${code})` : `Make request failed (${code})`);
    this.name = 'MakeError';
    this.code = code;
    this.status = status;
    this.sent = sent;
    this.retryAfter = retryAfter;
    this.makeCode = makeCode;
  }
}

/** Connection failures that happen before the request is written: nothing left. */
const BEFORE_SENDING =
  /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EADDRNOTAVAIL|UND_ERR_CONNECT_TIMEOUT|ERR_TLS_|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_|ERR_SSL_)/;
const MAKE_CODE = /^[A-Z]{2,4}\d{1,5}$/;

/** Retry-After (seconds or an HTTP date) -> milliseconds, undefined when absent or invalid. */
export function retryAfterMs(value, now) {
  if (typeof value !== 'string' || value.length > 64) return undefined;
  if (/^\d+$/.test(value.trim())) return Number(value) * 1000;
  if (!/^[A-Za-z]{3}, /.test(value)) return undefined;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

/** The body as text, refused past `limit` bytes (read in chunks, never whole). */
export async function readBounded(response, limit) {
  const tooLarge = () => new MakeError('too_large', { status: response.status });
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel?.().catch(() => {});
    throw tooLarge();
  }
  if (!response.body?.getReader) {
    const text = await response.text();
    if (Buffer.byteLength(text) > limit) throw tooLarge();
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function failure(err) {
  if (err instanceof MakeError) return err;
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
    return new MakeError('timeout', { sent: 'maybe' });
  }
  const code = String(err?.cause?.code ?? err?.code ?? '');
  return new MakeError('network', { sent: BEFORE_SENDING.test(code) ? 'no' : 'maybe' });
}

/** The code of an error body (`{ code: "IM310" }`), or undefined. Never its message. */
async function errorCode(response) {
  try {
    const body = JSON.parse(await readBounded(response, MAX_ERROR_BYTES));
    const code = body?.code;
    return typeof code === 'string' && MAKE_CODE.test(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One request to the API. Resolves `{ status, json }` (json undefined when a
 * 2xx body does not read); throws a MakeError otherwise.
 */
export async function request(
  { zone, token, method = 'GET', path, body },
  {
    fetchImpl = globalThis.fetch,
    now = Date.now,
    timeout = HTTP_TIMEOUT,
    limit = MAX_ANSWER_BYTES,
  } = {},
) {
  const signal = AbortSignal.timeout(Math.max(1, timeout));
  const headers = {
    'User-Agent': USER_AGENT,
    Accept: 'application/json',
    Authorization: `Token ${token}`,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetchImpl(`${apiBase(zone)}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
      redirect: 'manual',
    });
  } catch (err) {
    throw failure(err);
  }
  const { status } = response;
  if (status >= 200 && status < 300) {
    let json;
    try {
      json = JSON.parse(await readBounded(response, limit));
    } catch {
      // Answered 2xx: taken, whatever the body (too large or not JSON) says.
      json = undefined;
    }
    return { status, json };
  }
  const makeCode = status >= 400 ? await errorCode(response) : undefined;
  if (status < 400) await response.body?.cancel?.().catch(() => {});
  const served = Date.parse(response.headers?.get?.('date') ?? '');
  const retryAfter = () =>
    retryAfterMs(response.headers?.get?.('retry-after'), Number.isFinite(served) ? served : now());
  const opts = { status, makeCode };
  if (status >= 300 && status < 400) throw new MakeError('redirect', opts);
  if (status === 401) throw new MakeError('unauthorized', opts);
  if (status === 403) throw new MakeError('forbidden', opts);
  if (status === 404) throw new MakeError('not_found', opts);
  if (status === 400 || status === 422) throw new MakeError('invalid', opts);
  if (status === 429) {
    // The run endpoint documents 429 IM310 as "no execution was started".
    throw new MakeError('rate_limited', {
      ...opts,
      sent: makeCode === 'IM310' ? 'no' : 'maybe',
      retryAfter: retryAfter(),
    });
  }
  if (status >= 500) throw new MakeError('server', { ...opts, retryAfter: retryAfter() });
  throw new MakeError('http', opts);
}

/** Printable text without control characters, cut at `max`, the token taken out. */
export function cleanText(value, max, token) {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  let text = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ');
  if (token) text = text.split(token).join('***');
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** POST /scenarios/{id}/run (not responsive). Resolves `{ executionId }` ('' when it does not read). */
export async function runScenario({ zone, token, scenarioId, inputs }, opts = {}) {
  const body = { responsive: false };
  if (inputs && Object.keys(inputs).length) body.data = inputs;
  const { json } = await request(
    { zone, token, method: 'POST', path: `/scenarios/${scenarioId}/run`, body },
    { timeout: HTTP_TIMEOUT, ...opts },
  );
  const id = json?.executionId;
  return { executionId: typeof id === 'string' && EXECUTION_ID.test(id) ? id : '' };
}

/** GET /scenarios/{id}: the state of a scenario, its name cut at 30 characters. */
export async function getScenario({ zone, token, scenarioId }, opts = {}) {
  const { json } = await request(
    { zone, token, path: `/scenarios/${scenarioId}` },
    { timeout: READ_TIMEOUT, ...opts },
  );
  const s = json?.scenario;
  if (!s || typeof s !== 'object' || String(s.id) !== String(scenarioId)) {
    throw new MakeError('bad_answer', { status: 200 });
  }
  const flag = (v) => (typeof v === 'boolean' ? v : undefined);
  const dlq = Number.isSafeInteger(s.dlqCount) && s.dlqCount >= 0 ? s.dlqCount : undefined;
  return {
    name: cleanText(s.name, NAME_MAX, token),
    active: flag(s.isActive),
    paused: flag(s.isPaused),
    invalid: flag(s.isinvalid),
    incomplete: dlq,
  };
}

const EXECUTION_STATES = ['RUNNING', 'SUCCESS', 'WARNING', 'ERROR', 'PAUSED'];
export const FINAL_STATES = ['SUCCESS', 'WARNING', 'ERROR'];

/** GET /scenarios/{id}/executions/{executionId}: `{ status, errorName, error }`. */
export async function getExecution({ zone, token, scenarioId, executionId }, opts = {}) {
  const { json } = await request(
    { zone, token, path: `/scenarios/${scenarioId}/executions/${executionId}` },
    { timeout: READ_TIMEOUT, ...opts },
  );
  const status = json?.status;
  if (!EXECUTION_STATES.includes(status)) throw new MakeError('bad_answer', { status: 200 });
  const err = json.error && typeof json.error === 'object' ? json.error : {};
  const errorName = cleanText(err.name, 40, token).replace(/[^A-Za-z0-9 _.:-]/g, '');
  const parts = [err.name, err.message, err.causeModule?.appName, err.causeModule?.name]
    .filter((p) => typeof p === 'string' && p.trim())
    .map((p) => p.trim());
  return {
    status,
    errorName: status === 'SUCCESS' ? '' : errorName,
    error: status === 'SUCCESS' ? '' : cleanText(parts.join(' - '), ERROR_MAX, token),
  };
}
