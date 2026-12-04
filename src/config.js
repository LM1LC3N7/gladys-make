// -----------------------------------------------------------------------------
// The configuration typed in Gladys, read strictly. A number out of its
// bounds is brought back inside them; an empty or unreadable one takes its
// default. What is wrong is said by a code (`issues`), never by echoing the
// value: the API token is a secret.
// -----------------------------------------------------------------------------

import { BOUNDS, CONFIG, DEFAULTS, SCENARIO_ID, TOKEN, ZONES } from './constants.js';

/** A strict integer option: '' or text = the default; a decimal refused; bounded. */
export function integerOption(raw, key) {
  const [min, max] = BOUNDS[key];
  let n;
  if (typeof raw === 'number') n = raw;
  else if (typeof raw === 'string' && /^\s*-?\d+\s*$/.test(raw)) n = Number(raw);
  if (!Number.isInteger(n)) return DEFAULTS[key];
  return Math.min(max, Math.max(min, n));
}

/** A scenario id: its digits as a string, `undefined` when empty, `null` when it does not read. */
export function parseScenario(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  let text;
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) return null;
    text = String(raw);
  } else if (typeof raw === 'string') {
    // A control character (CR, LF…) is refused, never trimmed away.
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(raw.replace(/^ +| +$/g, ''))) return null;
    text = raw.trim();
  } else return null;
  if (text === '') return undefined;
  return SCENARIO_ID.test(text) ? text : null;
}

export function normalizeConfig(raw = {}) {
  const issues = [];
  const tokenRaw = raw[CONFIG.TOKEN];
  let token = '';
  if (typeof tokenRaw === 'string' && tokenRaw.trim()) {
    const text = tokenRaw.trim();
    if (TOKEN.test(text)) token = text;
    else issues.push('bad_token');
  } else if (tokenRaw !== undefined && tokenRaw !== null && typeof tokenRaw !== 'string') {
    issues.push('bad_token');
  }
  const zoneRaw = typeof raw[CONFIG.ZONE] === 'string' ? raw[CONFIG.ZONE].trim() : '';
  let zone = DEFAULTS[CONFIG.ZONE];
  if (zoneRaw) {
    if (ZONES.includes(zoneRaw)) zone = zoneRaw;
    else issues.push('bad_zone');
  }
  const scenarios = {};
  CONFIG.SCENARIOS.forEach((key, i) => {
    const id = parseScenario(raw[key]);
    if (id === null) issues.push(`bad_scenario_${i + 1}`);
    else if (id) scenarios[String(i + 1)] = id;
  });
  return {
    token,
    zone,
    scenarios,
    maxPerDay: integerOption(raw[CONFIG.MAX_PER_DAY], CONFIG.MAX_PER_DAY),
    maxPerMonth: integerOption(raw[CONFIG.MAX_PER_MONTH], CONFIG.MAX_PER_MONTH),
    issues,
  };
}
