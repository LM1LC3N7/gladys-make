// -----------------------------------------------------------------------------
// Entry point: SDK wiring only. Every handler is registered BEFORE connect(),
// and delegates to the App (src/app.js). Make is called only by the scene
// action "Run a Make scenario" (and the follow-up of that run) and by the
// "Check the scenarios" button.
//
// Environment variables provided by the Gladys supervisor, read by the SDK:
// GLADYS_HOST_API_URL, GLADYS_INTEGRATION_TOKEN, GLADYS_INTEGRATION_SELECTOR.
// -----------------------------------------------------------------------------

import { GladysIntegration, logger } from '@gladysassistant/integration-sdk';
import { App } from './src/app.js';
import { ACTIONS, SCENE_ACTIONS } from './src/constants.js';
import { createFileStore } from './src/store.js';

const gladys = new GladysIntegration();
const app = new App({ gladys, logger, store: createFileStore() });

gladys.onSceneAction(SCENE_ACTIONS.RUN, (fields) => app.sceneRun(fields));
gladys.onAction(ACTIONS.CHECK, () => app.check());
gladys.onConfigUpdated(async (config) => app.configUpdated(config));

// A disconnection stops nothing: no scene action can arrive meanwhile, and a
// run in flight finishes and is counted.
gladys.on('connected', () => {
  app.connected().catch((err) => logger.error('Start failed', err?.message ?? err));
});
gladys.handleShutdown(() => app.stop());

logger.info('Starting the Make integration...');
gladys.connect().catch((err) => {
  logger.error('Initial connection failed', err?.message ?? err);
  process.exit(1);
});
