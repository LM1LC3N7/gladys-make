// -----------------------------------------------------------------------------
// The manifest is the contract with Gladys and the store: these tests tie it
// to the code, so a key renamed on one side only fails here. When the Gladys
// core is cloned next to this repository (~/code/Gladys), its own manifest
// validator is run too.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ACTIONS,
  BOUNDS,
  CONFIG,
  DEFAULTS,
  SCENE_ACTIONS,
  SCENE_BUDGET,
  SLOTS,
  USER_AGENT,
  VERSION,
  ZONES,
} from '../src/constants.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('gladys-assistant-integration.json'));
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const index = read('index.js');
const field = (key) => manifest.config_schema.find((f) => f.key === key);

function* texts(node, path = '') {
  if (Array.isArray(node)) {
    for (const [i, item] of node.entries()) yield* texts(item, `${path}[${i}]`);
  } else if (node && typeof node === 'object') {
    if ('en' in node || 'fr' in node) {
      yield [path, node];
      return;
    }
    for (const [key, value] of Object.entries(node)) yield* texts(value, `${path}.${key}`);
  }
}

function* objects(node) {
  if (Array.isArray(node)) {
    for (const item of node) yield* objects(item);
  } else if (node && typeof node === 'object') {
    yield node;
    for (const value of Object.values(node)) yield* objects(value);
  }
}

test('the store basics: a provider, worldwide, Gladys 5.1', () => {
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.type, 'provider', 'a scene action and a button: no device');
  assert.equal(manifest.gladys_version, '>=5.1.0');
  assert.deepEqual(manifest.categories, ['services']);
  assert.deepEqual(manifest.transports, ['cloud']);
  assert.equal(manifest.countries, undefined, 'worldwide');
  assert.equal(manifest.name, 'Make');
  for (const lang of ['en', 'fr']) {
    const length = manifest.description[lang].length;
    assert.ok(length >= 10 && length <= 100, `description.${lang}: ${length} characters`);
    assert.ok(read(`docs/${lang}.md`).length >= 300, `docs/${lang}.md is too short for the store`);
  }
  assert.match(manifest.description.en, /^Unofficial/);
  assert.match(manifest.description.fr, /^Non officiel/);
  assert.match(read('docs/en.md'), /never\s+been\s+tested\s+with\s+a\s+real\s+Make\s+account/i);
  assert.match(read('docs/fr.md'), /jamais\s+été\s+testée\s+avec\s+un\s+vrai\s+compte\s+Make/i);
  assert.equal(manifest.keywords, undefined);
  assert.equal(manifest.widgets, undefined);
  assert.equal(
    manifest.scene_triggers,
    undefined,
    'no event: a scene running the scenario again would loop',
  );
  assert.equal(manifest.webhooks, undefined);
  assert.equal(manifest.location, undefined);
});

test('one version everywhere, semver, never pinned', () => {
  const semver = /^\d+\.\d+\.\d+$/;
  assert.match(pkg.version, semver);
  assert.equal(manifest.version, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(VERSION, pkg.version, 'the User-Agent version');
  assert.ok(USER_AGENT.startsWith(`gladys-make/${pkg.version} `));
  assert.equal(manifest.docker_image, `ghcr.io/lm1lc3n7/gladys-make:${pkg.version}`);
  assert.match(manifest.gladys_version, /^>=\d+\.\d+\.\d+$/, 'a range, never one version');
  assert.equal(pkg.scripts.test, 'node --test --test-timeout=60000');
  assert.equal(pkg.dependencies['@gladysassistant/integration-sdk'], '^0.16.1');
  assert.deepEqual(Object.keys(pkg.dependencies), ['@gladysassistant/integration-sdk']);
});

test('every text is bilingual, and the words the rules forbid are absent', () => {
  for (const [path, text] of texts(manifest)) {
    assert.ok(text.en?.trim() && text.fr?.trim(), `${path} needs en and fr`);
  }
  const all = [
    'gladys-assistant-integration.json',
    'README.md',
    'docs/en.md',
    'docs/fr.md',
    'src/i18n.js',
    'CHANGELOG.md',
    'TODO.md',
  ]
    .map(read)
    .join('\n');
  assert.doesNotMatch(all, /chiffr(?:é|em|er|ag|an)|encrypt/i);
  assert.match('Stockée chiffrée', /chiffr(?:é|em|er|ag|an)/i);
  assert.doesNotMatch('lettres, chiffres', /chiffr(?:é|em|er|ag|an)/i);
});

test('the configuration matches the code: keys, defaults, bounds, the secret', () => {
  for (const f of manifest.config_schema) {
    assert.doesNotMatch(f.key, /^gladys_/i);
    if (f.type === 'section') {
      assert.equal(f.default, undefined);
      for (const text of Object.values(f.description)) assert.ok(text.length <= 1000, f.key);
    }
    for (const link of f.links ?? []) assert.match(link.url, /^https:\/\//);
  }
  const keys = manifest.config_schema.filter((f) => f.type !== 'section').map((f) => f.key);
  assert.deepEqual(
    keys.sort(),
    [
      CONFIG.TOKEN,
      CONFIG.ZONE,
      ...CONFIG.SCENARIOS,
      CONFIG.MAX_PER_DAY,
      CONFIG.MAX_PER_MONTH,
    ].sort(),
  );
  const secrets = manifest.config_schema.filter((f) => f.type === 'secret');
  assert.deepEqual(
    secrets.map((f) => f.key),
    [CONFIG.TOKEN],
  );
  const token = field(CONFIG.TOKEN);
  assert.equal(token.default, undefined, 'never a default secret');
  assert.match(
    token.description.en,
    /^Kept by Gladys in its database, never shown again, sent only to the Make API/,
  );
  assert.match(
    token.description.fr,
    /^Gardé par Gladys dans sa base, jamais réaffiché, envoyé seulement à l'API Make/,
  );
  assert.deepEqual(
    field(CONFIG.ZONE).options.map((o) => o.value),
    ZONES,
  );
  for (const [key, value] of Object.entries(DEFAULTS)) assert.equal(field(key).default, value, key);
  for (const [key, [min, max]] of Object.entries(BOUNDS)) {
    assert.equal(field(key).type, 'number');
    assert.equal(field(key).min, min, key);
    assert.equal(field(key).max, max, key);
    for (const lang of ['en', 'fr'])
      assert.ok(field(key).description[lang].includes(`${max}`), key);
  }
  for (const key of CONFIG.SCENARIOS) assert.equal(field(key).type, 'string', key);
});

test('the button and the scene action match the handlers', () => {
  assert.deepEqual(
    manifest.actions.map((a) => a.key),
    Object.values(ACTIONS),
  );
  assert.ok(index.includes('onAction(ACTIONS.CHECK'));
  for (const action of manifest.actions) {
    assert.ok(action.timeout_seconds >= 5 && action.timeout_seconds <= 120);
    assert.equal(action.fields, undefined, 'no field: an older core would drop them');
  }
  assert.deepEqual(
    manifest.scene_actions.map((a) => a.key),
    Object.values(SCENE_ACTIONS),
  );
  assert.ok(index.includes('onSceneAction(SCENE_ACTIONS.RUN,'));
  const [scene] = manifest.scene_actions;
  assert.ok(
    scene.timeout_seconds * 1000 >= SCENE_BUDGET + 15_000 + 2000,
    'the budget ends before Gladys gives up, its 15 s wait for the connection included',
  );
  const slot = scene.fields.find((f) => f.key === 'scenario');
  assert.deepEqual(
    slot.options.map((o) => o.value),
    SLOTS,
  );
  assert.equal(slot.default, '1');
  assert.deepEqual(
    scene.fields.find((f) => f.key === 'wait').options.map((o) => o.value),
    ['no', 'yes'],
  );
  assert.deepEqual(
    scene.outputs.map((o) => [o.key, o.type]),
    [
      ['execution_id', 'string'],
      ['status', 'string'],
      ['error', 'string'],
    ],
  );
  for (const f of scene.fields) assert.notEqual(f.type, 'secret');
  assert.deepEqual(
    scene.fields.filter((x) => x.required).map((f) => f.key),
    ['scenario'],
  );
  assert.deepEqual(JSON.parse(scene.fields[1].placeholder.en), { room: 'kitchen' });
});

test('every select option follows the core rules (label, value, unique)', () => {
  for (const node of objects(manifest)) {
    if (node.type !== 'select' || !Array.isArray(node.options)) continue;
    const values = node.options.map((o) => o.value);
    assert.equal(new Set(values).size, values.length);
    for (const option of node.options) {
      assert.ok(typeof option.value === 'string' || Number.isInteger(option.value));
      for (const lang of ['en', 'fr']) {
        const label = option.label[lang];
        assert.equal(typeof label, 'string');
        assert.ok(label.length > 0 && label === label.trim());
      }
      assert.deepEqual(Object.keys(option).sort(), ['label', 'value']);
    }
  }
  assert.equal(JSON.stringify(manifest).includes('supported_options'), false, 'no device feature');
});

test('the licence and the notices ship in the image; LICENSE names nobody', () => {
  const dockerfile = read('Dockerfile');
  assert.match(dockerfile, /COPY LICENSE THIRD_PARTY_NOTICES\.md/);
  assert.doesNotMatch(read('LICENSE'), /Copyright \d{4} [A-Z]/, 'no personal name');
  for (const file of ['README.md', 'docs/en.md', 'docs/fr.md', 'THIRD_PARTY_NOTICES.md']) {
    assert.match(read(file), /developers\.make\.com/, file);
  }
});

const core = join(homedir(), 'code/Gladys/server/lib/external-integration');
test(
  'the Gladys core validator accepts the manifest',
  { skip: !existsSync(core) && 'Gladys core not cloned' },
  async (t) => {
    // In a child process and a temporary directory: requiring the core opens
    // its database files in the working directory.
    const dir = await mkdtemp(join(tmpdir(), 'make-core-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const script = `
      const mod = require(${JSON.stringify(join(core, 'externalIntegration.validateManifest.js'))});
      const validate = mod.validateManifest ?? mod;
      try { validate(${JSON.stringify(manifest)}); process.exit(0); }
      catch (err) { console.log('INVALID', err.message, JSON.stringify(err.properties ?? err.errors ?? '')); process.exit(3); }
    `;
    const result = spawnSync(process.execPath, ['-e', script], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(
      result.status,
      0,
      result.stdout
        .split('\n')
        .filter((l) => /INVALID/.test(l))
        .join('\n'),
    );
  },
);
