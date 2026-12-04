// -----------------------------------------------------------------------------
// Texts shown to the user (status, button, scene errors), English and French.
// None of them ever holds the token, the inputs of a run, or what Make
// answered word for word (only a scenario name cut at 30 characters, an
// error name, and the error text given to the scene as an output).
// -----------------------------------------------------------------------------

const n = (value, lang) => value.toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US');
const list = (slots) => slots.join(', ');

const RESULT = {
  RUNNING: { en: 'running', fr: 'en cours' },
  SUCCESS: { en: 'success', fr: 'réussie' },
  WARNING: { en: 'warning', fr: 'avertissement' },
  ERROR: { en: 'error', fr: 'erreur' },
  PAUSED: { en: 'waiting', fr: 'en attente' },
  UNKNOWN: { en: 'follow-up stopped, state unknown', fr: 'suivi arrêté, état inconnu' },
};

export const T = {
  status: {
    config_unread: (seconds) => ({
      en: `The configuration could not be read from Gladys: new try in ${seconds} s.`,
      fr: `La configuration n'a pas pu être lue depuis Gladys : nouvel essai dans ${seconds} s.`,
    }),
    no_token: {
      en: 'Paste a Make API token (scopes scenarios:read and scenarios:run) in the configuration.',
      fr: 'Collez un jeton d’API Make (portées scenarios:read et scenarios:run) dans la configuration.',
    },
    bad_token: {
      en: 'The API token does not read (16 to 200 characters, no space): copy it again from your Make profile.',
      fr: 'Le jeton d’API est illisible (16 à 200 caractères, sans espace) : copiez-le à nouveau depuis votre profil Make.',
    },
    bad_zone: {
      en: 'Unknown zone: choose the one in the address of your Make account (eu1, eu2, us1, us2).',
      fr: 'Zone inconnue : choisissez celle de l’adresse de votre compte Make (eu1, eu2, us1, us2).',
    },
    bad_scenario: (slots) => ({
      en: `Scenario ${list(slots)}: not a scenario id (digits only, as in the address of the scenario: …/scenarios/1234567/edit).`,
      fr: `Scénario ${list(slots)} : pas un identifiant de scénario (des chiffres seulement, comme dans l’adresse du scénario : …/scenarios/1234567/edit).`,
    }),
    no_scenario: {
      en: 'Type the id of at least one scenario in the configuration.',
      fr: 'Saisissez l’identifiant d’au moins un scénario dans la configuration.',
    },
    token_refused: {
      en: 'Make refused the API token (401): no scenario is run with it. Paste a new token, or press "Check the scenarios" to try it again.',
      fr: 'Make a refusé le jeton d’API (401) : aucun scénario n’est lancé avec. Collez un nouveau jeton, ou appuyez sur « Vérifier les scénarios » pour le réessayer.',
    },
    paused: (minutes, why) => {
      const cause =
        why === 'rate_limited'
          ? {
              en: 'Make refused to run (429: limit of operations or credits reached)',
              fr: 'Make a refusé de lancer (429 : limite d’opérations ou de crédits atteinte)',
            }
          : { en: 'Make is failing (5xx)', fr: 'Make est en panne (5xx)' };
      return {
        en: `${cause.en}: no scenario is run for about ${minutes} min.`,
        fr: `${cause.fr} : aucun scénario n’est lancé pendant environ ${minutes} min.`,
      };
    },
    ready: ({ slots, day, maxDay, month, maxMonth }) => ({
      en: `Ready to run scenario ${list(slots)}. Runs counted by this module: ${n(day, 'en')} of ${n(maxDay, 'en')} over 24 hours, ${n(month, 'en')} of ${n(maxMonth, 'en')} over 30 days.`,
      fr: `Prêt à lancer le scénario ${list(slots)}. Lancements comptés par ce module : ${n(day, 'fr')} sur ${n(maxDay, 'fr')} sur 24 heures, ${n(month, 'fr')} sur ${n(maxMonth, 'fr')} sur 30 jours.`,
    }),
    scenario_paused: (slot, minutes) => ({
      en: `Scenario ${slot}: paused about ${minutes} min after several refusals (4xx) in a row; saving the configuration or a success of the button lifts the pause.`,
      fr: `Scénario ${slot} : en pause environ ${minutes} min après plusieurs refus (4xx) d'affilée ; enregistrer la configuration ou un succès du bouton lève la pause.`,
    }),
    refused: (slots) => ({
      en: `Scenario ${list(slots)}: Make knows no such scenario in this zone (404): no scene runs it any more. Check its id and the zone, or press "Check the scenarios".`,
      fr: `Scénario ${list(slots)} : Make ne connaît pas ce scénario dans cette zone (404) : plus aucune scène ne le lance. Vérifiez son identifiant et la zone, ou appuyez sur « Vérifier les scénarios ».`,
    }),
    result: (slot, { status, errorName }) => {
      const r = RESULT[status] ?? { en: 'unknown', fr: 'inconnu' };
      const name = errorName ? ` (${errorName})` : '';
      return {
        en: `Scenario ${slot}, last run: ${r.en}${name}.`,
        fr: `Scénario ${slot}, dernier lancement : ${r.fr}${name}.`,
      };
    },
    data_unsafe: (left) => ({
      en: `/data cannot keep the count (unreadable, too slow or not writable): ${left} run(s) left of the spare budget (2 per module start and per 24 hours, counted in memory), then nothing is run.`,
      fr: `/data ne peut pas garder le décompte (illisible, trop lent ou non inscriptible) : encore ${left} lancement(s) du budget de secours (2 par démarrage du module et par 24 heures, comptés en mémoire), puis plus rien n’est lancé.`,
    }),
  },

  prefix: {
    no: { en: 'Nothing run on Make', fr: 'Rien lancé sur Make' },
    maybe: {
      en: 'Run asked to Make without a clear answer (the scenario may have started; counted, not tried again)',
      fr: 'Lancement demandé à Make sans réponse claire (le scénario a pu démarrer ; compté, pas de nouvel essai)',
    },
    refused: {
      en: 'Make refused the run (counted all the same, not tried again)',
      fr: 'Make a refusé le lancement (compté quand même, pas de nouvel essai)',
    },
    check: { en: 'Check', fr: 'Vérification' },
  },

  // Why a run did not leave, or got no clear answer.
  reason: {
    config_unread: {
      en: 'the configuration is not read yet',
      fr: "la configuration n'est pas encore lue",
    },
    config_changed: {
      en: 'the configuration changed while the run waited for its turn',
      fr: 'la configuration a changé pendant que le lancement attendait son tour',
    },
    no_token: {
      en: 'no API token in the configuration',
      fr: 'pas de jeton d’API dans la configuration',
    },
    bad_token: { en: 'the API token does not read', fr: 'le jeton d’API est illisible' },
    bad_zone: { en: 'unknown zone', fr: 'zone inconnue' },
    bad_slot: { en: 'unknown scenario choice', fr: 'choix de scénario inconnu' },
    no_scenario: {
      en: 'no scenario id for this choice in the configuration',
      fr: 'pas d’identifiant de scénario pour ce choix dans la configuration',
    },
    bad_scenario: {
      en: 'the scenario id of this choice does not read',
      fr: "l'identifiant de scénario de ce choix est illisible",
    },
    bad_inputs: {
      en: 'the inputs are not a JSON object',
      fr: 'les entrées ne sont pas un objet JSON',
    },
    inputs_too_large: {
      en: 'the inputs are larger than 8 KB',
      fr: 'les entrées dépassent 8 Ko',
    },
    data_unsafe: {
      en: '/data cannot keep the count and the spare budget (2 runs per 24 hours) is used',
      fr: '/data ne peut pas garder le décompte et le budget de secours (2 lancements par 24 heures) est épuisé',
    },
    queue_full: {
      en: 'too many runs waiting for their turn',
      fr: 'trop de lancements attendent leur tour',
    },
    time: { en: 'no time left for the request', fr: 'plus le temps de faire la requête' },
    stopped: { en: 'the integration stopped', fr: "l'intégration s'est arrêtée" },
    paused_rate_limited: (m) => ({
      en: `paused after a 429 of Make (about ${m} min left)`,
      fr: `en pause après un 429 de Make (encore environ ${m} min)`,
    }),
    paused_server: (m) => ({
      en: `paused after a 5xx of Make (about ${m} min left)`,
      fr: `en pause après un 5xx de Make (encore environ ${m} min)`,
    }),
    paused_client: (m) => ({
      en: `this scenario is paused after several refusals (4xx) in a row (about ${m} min left)`,
      fr: `ce scénario est en pause après plusieurs refus (4xx) d'affilée (encore environ ${m} min)`,
    }),
    burst: { en: 'more than 6 runs in a minute', fr: 'plus de 6 lancements en une minute' },
    cap_day: {
      en: 'the cap of runs over 24 hours is reached',
      fr: 'le plafond de lancements sur 24 heures est atteint',
    },
    cap_month: {
      en: 'the cap of runs over 30 days is reached',
      fr: 'le plafond de lancements sur 30 jours est atteint',
    },
    token_refused: {
      en: 'Make refused this API token (401) at the last request',
      fr: 'Make a refusé ce jeton d’API (401) à la dernière requête',
    },
    scenario_refused: {
      en: 'Make knew no such scenario in this zone at the last run (404)',
      fr: 'Make ne connaissait pas ce scénario dans cette zone au dernier lancement (404)',
    },
    unauthorized: {
      en: 'Make refused the API token (401)',
      fr: 'Make a refusé le jeton d’API (401)',
    },
    forbidden: {
      en: 'Make answered 403 (a scope missing on the token, or a plan without API access)',
      fr: 'Make a répondu 403 (une portée manque au jeton, ou une offre sans accès à l’API)',
    },
    not_found: {
      en: 'Make knows no such scenario in this zone (404)',
      fr: 'Make ne connaît pas ce scénario dans cette zone (404)',
    },
    invalid: {
      en: 'Make refused the request (400: scenario not active, or inputs not accepted)',
      fr: 'Make a refusé la requête (400 : scénario inactif, ou entrées refusées)',
    },
    rate_limited: {
      en: 'Make answered 429 (limit of operations or credits, or of requests)',
      fr: 'Make a répondu 429 (limite d’opérations ou de crédits, ou de requêtes)',
    },
    server: { en: 'Make failed (5xx)', fr: 'Make en panne (5xx)' },
    timeout: { en: 'Make did not answer in time', fr: "Make n'a pas répondu à temps" },
    too_soon: {
      en: 'one check every 10 seconds, try again in a moment',
      fr: 'une vérification toutes les 10 secondes, réessayez dans un instant',
    },
    network: { en: 'network error', fr: 'erreur réseau' },
    redirect: { en: 'unexpected redirect', fr: 'redirection inattendue' },
    too_large: { en: 'answer too large', fr: 'réponse trop grande' },
    bad_answer: { en: 'answer not understood', fr: 'réponse incomprise' },
    http: { en: 'unexpected answer', fr: 'réponse inattendue' },
  },

  check: {
    counts: ({ day, maxDay, month, maxMonth }) => ({
      en: `Runs counted: ${n(day, 'en')} of ${n(maxDay, 'en')} over 24 hours, ${n(month, 'en')} of ${n(maxMonth, 'en')} over 30 days.`,
      fr: `Lancements comptés : ${n(day, 'fr')} sur ${n(maxDay, 'fr')} sur 24 heures, ${n(month, 'fr')} sur ${n(maxMonth, 'fr')} sur 30 jours.`,
    }),
  },
};

/** One line of the button "Check the scenarios". */
export function checkLine(slot, { scenario, code, paused, bad }) {
  if (bad) {
    return {
      en: `Scenario ${slot}: the id does not read.`,
      fr: `Scénario ${slot} : l'identifiant est illisible.`,
    };
  }
  if (paused) {
    return {
      en: `Scenario ${slot}: not read, Make asked to wait (about ${paused} min).`,
      fr: `Scénario ${slot} : non lu, Make a demandé d'attendre (environ ${paused} min).`,
    };
  }
  if (code) {
    const r = T.reason[code] ?? T.reason.http;
    return { en: `Scenario ${slot}: ${r.en}.`, fr: `Scénario ${slot} : ${r.fr}.` };
  }
  const s = scenario;
  const name = s.name ? `"${s.name}"` : '';
  const en = [];
  const fr = [];
  if (s.active === false) {
    en.push('inactive: Make refuses to run it');
    fr.push('inactif : Make refuse de le lancer');
  } else if (s.active === true) {
    en.push('active');
    fr.push('actif');
  }
  if (s.paused) {
    en.push('paused by Make');
    fr.push('mis en pause par Make');
  }
  if (s.invalid) {
    en.push('invalid (fix it in Make)');
    fr.push('invalide (à corriger dans Make)');
  }
  if (s.incomplete) {
    en.push(`${s.incomplete} incomplete execution(s)`);
    fr.push(`${s.incomplete} exécution(s) incomplète(s)`);
  }
  return {
    en: `Scenario ${slot} ${name}: found${en.length ? `, ${en.join(', ')}` : ''}.`.replace(
      '  ',
      ' ',
    ),
    fr: `Scénario ${slot} ${name} : trouvé${fr.length ? `, ${fr.join(', ')}` : ''}.`.replace(
      '  ',
      ' ',
    ),
  };
}

/** An Error for a scene log: English first, then French. */
export function sceneError(message) {
  return new Error(`${message.en} | ${message.fr}`);
}

/** A reason alone, as a two-language message. */
export function reasonMessage(code, prefix = T.prefix.no, minutes = 1) {
  const entry = T.reason[code] ?? T.reason.http;
  const r = typeof entry === 'function' ? entry(minutes) : entry;
  return { en: `${prefix.en}: ${r.en}.`, fr: `${prefix.fr} : ${r.fr}.` };
}

/** Two messages joined by a space. */
export const join = (a, b) => ({ en: `${a.en} ${b.en}`, fr: `${a.fr} ${b.fr}` });
