# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration**: a Node.js service (Node 22+, ESM,
no build step) that runs in its own sandboxed Docker container and talks to
Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js),
its only runtime dependency. It started from the official JavaScript template.
It runs Make scenarios through the Make API v2.

## Commands

```bash
npm install
npm test                                  # node --test, the built-in runner
node --test test/app.test.js              # one file
node --test --test-name-pattern "cap"     # tests whose name matches
npm run lint                              # ESLint
npm run format:check                      # Prettier, as the CI runs it
npm run format                            # Prettier, fix in place
npx github:GladysAssistant/integration-store .   # store admission checks
```

The CI (`.github/workflows/ci.yml`) runs `format:check`, `lint` and `test` on
Node 22 and 24, and builds the Docker image: run the three commands before
pushing.

## Architecture

```
index.js            SDK wiring only: handlers registered before connect()
src/app.js          queue, guards (caps, spare budget, pauses, refused token/scenarios), runs, follow-up, /data, status
src/http.js         the only network code: timeout, User-Agent, token header, bounded body, "may have started"
src/config.js       strict reading of the configuration (token, zone, scenario ids, caps)
src/store.js        /data state file (missing vs unreadable, atomic write)
src/i18n.js         status, button and scene texts (en, fr)
src/constants.js    manifest keys, bounds, delays
scripts/mutants.mjs mutation check (scripts/mutants.json)
scripts/cover.mjs   cover.png
```

## Module rules

- Make is called only by the scene action (its run, then the reads of that
  execution) and by the "Check the scenarios" button: never at start, on a
  reconnection, on a configuration change, nor by another timer.
- A run that may have started is never tried again (a run = operations).
  The caps are reserved AND saved in /data before the request; when /data
  cannot keep them, only the spare budget (2 runs / 24 h, memory) leaves.
  Given back only when nothing surely ran (before sending, 429 IM310).
- A scene runs only the scenario ids of the configuration.
- No scene trigger: an event at the end of a run would let a scene loop.
- The API token is a secret: never in a log, a status, /data or a message; a
  refused token is kept as two 8-bit salted fingerprints; a new token is
  always tried. A 401/403 on an execution read is never a token refusal.
- Manifest keys (config, button, scene action, fields, outputs) are forever.
- Docs, README, TODO.md, i18n follow the code.

## Rules

- **External ids are forever.** Build them with
  `gladys.externalIds(type, platformId)`, `platformId` being the unique id the
  platform gives the device (serial, cloud id, MAC), never a label. Gladys keys
  devices, their history, scenes and dashboards on them: changing one creates a
  new device and orphans the old one. The same goes for every key users store:
  manifest `config_schema`, `actions`, widget and scene keys, feature keys.
- **The container rootfs is read-only.** Write only under `/data`, the one
  writable volume. Never log tokens, passwords or API keys.
- **Versions belong to the Release workflow** (Actions → Release). Never edit
  `version` in `package.json` or in the manifest, nor the `docker_image` tag,
  by hand — except for a hand-pushed release tag, which bumps all three together
  before tagging (0.1.0 was set that way when leaving the template). `test/manifest.test.js` checks they agree.
- **Changelog.** Every user-visible change adds a line under `## [Unreleased]`
  in `CHANGELOG.md` (`### Added`, `Changed`, `Fixed`, `Removed`, `Security`).
  Never write a version heading: the Release workflow moves the section, and it
  becomes the notes of the GitHub Release.
- **Manifest.** Texts are multi-language objects `{ "en": ..., "fr": ... }`:
  `label`, `description` and `placeholder` alike, never a plain string. The
  catalog `description` holds 10 to 100 characters per language. A field the
  older cores do not know needs a higher `gladys_version` minimum
  (`categories`: 4.86.0; `widgets`, `scene_triggers`, `scene_actions`,
  `type: "provider"`: 5.1.0). `test/manifest.test.js` ties the manifest to the
  code (defaults, action, scene and widget handlers): change both sides
  together.
- **User-facing text** is bilingual (English and French): action messages,
  manifest texts, and `docs/en.md` / `docs/fr.md`, kept in sync.
- **Style.** Prettier formats, ESLint catches mistakes. Comments explain why,
  in English. Tests never touch the network.
