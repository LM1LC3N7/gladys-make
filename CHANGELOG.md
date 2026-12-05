# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.2] - 2026-12-05

### Changed

- Cover: the official logo of Make (with its trademark notice)

## [0.1.1] - 2026-12-04

### Added

- Scene action "Run a Make scenario": one of three scenarios of the
  configuration, optional inputs (a JSON object), optional wait for the result
  (outputs `execution_id`, `status`, `error`).
- Follow-up of a run in the background; the status shows the last result of
  each scenario.
- Button "Check the scenarios" (name, active, paused, invalid, incomplete
  executions; runs nothing).
- Caps of runs over 24 hours and 30 days, 6 runs per minute, counted and saved
  before each request; spare budget of 2 runs per 24 hours when `/data` cannot
  keep the count; no retry of a run that may have started; pauses after a 429
  or a 5xx; a refused token or an unknown scenario no longer used by scenes.
- A `/data` that is valid JSON without a `calls` list counts as unreadable (spare
  budget only, never overwritten; delete the file to start again); an unreadable
  entry counts for 1 run. The spare budget is given back at each module start.
- A 403 pauses every scenario from the first refusal; other 4xx pause one scenario
  after three. The button reads at most once per 10 seconds; the follow-up reads
  nothing with a refused token and shows "follow-up stopped, state unknown" when it
  ends without a final state.

[Unreleased]: https://github.com/LM1LC3N7/gladys-make/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/LM1LC3N7/gladys-make/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-make/releases/tag/v0.1.1
