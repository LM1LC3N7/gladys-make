import { test } from 'node:test';
import assert from 'node:assert/strict';
import { integerOption, normalizeConfig, parseScenario } from '../src/config.js';
import { TOKEN } from './helpers/app.js';

test('scenario ids: digits only, 1 to 12 of them, no leading zero', () => {
  assert.equal(parseScenario('1234567'), '1234567');
  assert.equal(parseScenario('  42 '), '42');
  assert.equal(parseScenario(42), '42');
  assert.equal(parseScenario(''), undefined);
  assert.equal(parseScenario('   '), undefined);
  assert.equal(parseScenario(undefined), undefined);
  for (const bad of [
    '0',
    '012',
    '1.5',
    '-3',
    '12a',
    '1234567890123',
    '../1',
    '1\r\n',
    1.5,
    -1,
    {},
  ]) {
    assert.equal(parseScenario(bad), null, String(bad));
  }
});

test('the token, the zone, the options; issues by code only', () => {
  const c = normalizeConfig({
    api_token: `  ${TOKEN}  `,
    zone: 'us1',
    scenario_1: '111',
    scenario_2: 'nope',
    max_runs_per_day: '2.5',
    max_runs_per_month: 999999,
  });
  assert.equal(c.token, TOKEN);
  assert.equal(c.zone, 'us1');
  assert.deepEqual(c.scenarios, { 1: '111' });
  assert.deepEqual(c.issues, ['bad_scenario_2']);
  assert.equal(c.maxPerDay, 10, 'a decimal is the default');
  assert.equal(c.maxPerMonth, 30000, 'bounded');
  assert.equal(JSON.stringify(c.issues).includes('nope'), false);
  for (const bad of ['short', 'a b c d e f g h i j', `${TOKEN}\r\nX: y`, 'é'.repeat(20), 42]) {
    const d = normalizeConfig({ api_token: bad });
    assert.deepEqual(d.issues, ['bad_token'], String(bad));
    assert.equal(d.token, '');
  }
  assert.deepEqual(normalizeConfig({ zone: 'eu1.evil.com' }).issues, ['bad_zone']);
  assert.equal(normalizeConfig({}).zone, 'eu1');
  assert.equal(normalizeConfig({}).token, '');
  assert.deepEqual(normalizeConfig({}).issues, []);
  assert.equal(integerOption(0, 'max_runs_per_day'), 1);
  assert.equal(integerOption(' 7 ', 'max_runs_per_day'), 7);
  assert.equal(integerOption('', 'max_runs_per_day'), 10);
  assert.equal(integerOption(null, 'max_runs_per_month'), 200);
});
