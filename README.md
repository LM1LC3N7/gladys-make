# Make for Gladys Assistant

Unofficial [Gladys Assistant](https://gladysassistant.com) integration, not affiliated with Make
(formerly Integromat): run a Make scenario from your scenes, and follow its state and errors.

- The scene action **"Run a Make scenario"** starts one of the three scenarios of the
  configuration through the official Make API (`developers.make.com/api-documentation`), with
  optional scenario inputs; with "wait", it gives the result (`SUCCESS`, `WARNING`, `ERROR`…) and
  the error as outputs.
- A run that has not ended is followed in the background for about 18 minutes: the status shows
  the last result of each scenario. The button **"Check the scenarios"** reads their state and
  runs nothing.
- Each run uses operations of your Make plan: caps of runs in the module (over 24 hours and 30
  days, 6 per minute), counted and saved in `/data` before each request; a spare budget of 2 runs
  per 24 hours when `/data` cannot keep the count.
- A run that may have started is never tried again; pauses after a 429 or a 5xx; a refused token
  (401) or an unknown scenario (404) is no longer used by scenes.
- The API token and the inputs never reach the logs, the status nor `/data`.
- Needs a paid Make plan (the API is reserved to paid plans). Never tested with a real Make
  account yet: built against fake servers written after the official documentation.

User guide: [English](docs/en.md) · [Français](docs/fr.md).

## Development

```bash
npm install
npm test             # node --test
npm run lint
npm run format:check
```

Node 22 or later, ESM, no build step. The only runtime dependency is
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js).
See `CLAUDE.md` for the architecture and the rules, `TODO.md` for the decisions and what remains
to check.

## Licence

Apache-2.0 (see `LICENSE` and `THIRD_PARTY_NOTICES.md`). "Make" is a name of its owner, used only
to say which service is called.

Make and its logo are trademarks of Celonis s.r.o.. This integration is unofficial and is not affiliated with, endorsed or sponsored by Celonis s.r.o..
