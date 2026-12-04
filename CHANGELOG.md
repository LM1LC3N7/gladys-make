# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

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
