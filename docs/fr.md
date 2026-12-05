# Make pour Gladys Assistant

Intégration non officielle, sans lien avec Make (ex-Integromat). Elle n'a jamais été testée avec
un vrai compte Make pour l'instant : elle a été construite et testée contre de faux serveurs écrits
d'après la documentation officielle de l'API (`developers.make.com/api-documentation`). Dites-nous
comment ça se passe.

## Ce qu'elle fait

- L'action de scène **Lancer un scénario Make** démarre un des trois scénarios saisis dans la
  configuration, par l'API de Make (`POST /scenarios/{id}/run`). Une scène ne peut lancer aucun
  autre scénario de votre compte.
- Avec **Attendre le résultat : oui**, l'action lit l'exécution quelques fois (après 2, 5, 9, 14,
  19 s…) et donne son résultat s'il arrive dans le budget de la scène (20 s environ). Sorties pour
  les actions suivantes : `execution_id`, `status` (`STARTED` sans attente, puis `RUNNING`,
  `SUCCESS`, `WARNING`, `ERROR`, `PAUSED`, ou `UNKNOWN` quand l'état n'a pas pu être lu) et `error`
  (l'erreur de Make, 300 caractères au plus).
- Un lancement pas encore fini est suivi en arrière-plan (lectures 10 s, 30 s, 1 min, 2 min, 5 min
  et 10 min après le lancement, puis plus rien) : le statut de l'intégration montre le dernier
  résultat de chaque scénario (réussi, avertissement, erreur et le nom de l'erreur). Ce suivi est
  perdu au redémarrage.
- Le bouton **Vérifier les scénarios** lit le nom et l'état de chaque scénario (actif, en pause,
  invalide, exécutions incomplètes). Il ne lance rien et ne consomme aucune opération.

Make n'est appelé que par l'action de scène (et le suivi de son lancement) et par le bouton : jamais
au démarrage, à une reconnexion ou à un changement de configuration. Aucun déclencheur de scène
n'est émis à la fin d'un lancement : une scène qu'il démarrerait et qui relancerait le scénario
bouclerait. Servez-vous plutôt des sorties de l'action.

## Prérequis

- Gladys Assistant 5.1 ou plus récent (actions de scène).
- **Une offre Make payante** : l'API de Make est réservée aux offres payantes pour la plupart de
  ses points d'accès.
- Un jeton d'API : dans Make, ouvrez votre profil, onglet **API access**, **Add token**, et cochez
  seulement les portées **scenarios:read** et **scenarios:run**.
- Le scénario doit être **actif** (Make refuse de lancer un scénario inactif). Pour qu'il ne tourne
  que quand Gladys le demande, réglez sa planification sur **On demand**.

## Configuration

- **Jeton d'API Make** : gardé par Gladys dans sa base, jamais réaffiché, envoyé seulement à l'API
  Make de la zone choisie, et jamais écrit dans les journaux, le statut ou `/data`. Un jeton
  illisible (16 à 200 caractères, sans espace) est refusé et jamais réaffiché.
- **Zone du compte Make** : le début de l'adresse de votre compte (`https://eu1.make.com/…`
  correspond à `eu1` ; `eu2`, `us1`, `us2`).
- **Scénario 1 à 3** : les chiffres de l'adresse du scénario (`…/scenarios/1234567/edit`
  correspond à `1234567`).
- **Nombre maximal de lancements sur 24 heures** (1 à 1000, 10 par défaut) et **sur 30 jours**
  (1 à 30000, 200 par défaut), tous scénarios confondus.

## Coûts et plafonds

Chaque lancement consomme des opérations (ou crédits) de votre offre Make, autant que les modules
du scénario en traitent. Le module compte des **lancements**, pas des opérations : divisez ce que
permet votre offre par ce qu'un lancement consomme. Le plafond sur 30 jours est glissant, ce n'est
pas votre mois de facturation Make.

- Un lancement est compté, et le décompte enregistré dans `/data`, **avant** que sa requête parte :
  le décompte survit à un redémarrage.
- **6 lancements par minute** au plus, quels que soient les plafonds.
- Quand `/data` ne peut pas garder le décompte (illisible, trop lent, ou un enregistrement qui
  échoue), seul un **budget de secours de 2 lancements par 24 heures** part, compté en mémoire ;
  au-delà, les lancements sont refusés jusqu'à ce que `/data` remarche. Le statut le dit. Ce budget
  est **rendu à chaque démarrage du module** (il n'est qu'en mémoire) : 2 lancements par démarrage
  et par 24 heures ; les lancements d'une scène partent d'un clic ou d'une scène, jamais d'une
  minuterie, donc un redémarrage ne les consomme pas seul.
- Un `/data` qui est du JSON valide mais **sans liste `calls`** (un fichier d'un autre module, ou
  abîmé) est traité comme illisible : budget de secours seulement, relu toutes les 10 s, jamais
  écrasé. Une entrée de `calls` illisible compte pour 1 lancement, jamais ignorée. Pour sortir d'un
  fichier étranger : supprimez `make-state.json` du dossier `/data` du module (seul un fichier
  absent est un décompte vide).
- Un lancement sans réponse claire (délai dépassé, connexion coupée, 5xx) reste compté et **n'est
  pas réessayé** : un second essai pourrait lancer le scénario deux fois. Un refus de Make (une
  réponse 4xx) est compté lui aussi, car la documentation ne dit pas que rien n'a tourné. Le
  lancement n'est rendu que si rien n'est parti (nom ou connexion refusés avant l'envoi) ou si
  Make répond 429 avec le code `IM310`, documenté comme « aucune exécution démarrée ».

## Quand Make refuse

- **401** sur un lancement ou sur le bouton : le jeton est refusé. Aucune scène ne s'en sert plus
  (deux empreintes de 8 bits gardées dans `/data`, jamais le jeton). Un nouveau jeton saisi dans la
  configuration est essayé aussitôt ; le bouton peut réessayer le jeton refusé, et son succès lève
  le refus. Un 401 en lisant l'état d'une exécution n'est pas pris pour un refus du jeton.
- **404** sur un lancement : Make ne connaît pas ce scénario dans cette zone. Les scènes ne le
  lancent plus, jusqu'à ce que son identifiant ou la zone change, ou que le bouton le trouve.
- **429** (opérations ou crédits épuisés, organisation en pause) : aucun scénario n'est lancé
  pendant le temps donné par Make (`Retry-After`), sinon 60 s doublées à chaque fois, 6 h au plus ;
  gardé au redémarrage.
- **5xx** : une pause de 60 s, doublée à chaque fois, 6 h au plus.
- **403** (portée manquante, offre sans accès à l'API : la cause est commune au jeton) : dès le
  premier refus, **tous** les scénarios sont en pause (60 s, doublée, 6 h au plus).
- **400, 422, 3xx et autres 4xx** : dès le troisième refus d'affilée d'un scénario, une pause de ce
  scénario seulement (60 s, doublée, 6 h au plus) ; enregistrer la configuration ou un succès du
  bouton la lève.
- Le bouton « Vérifier les scénarios » lit au plus **une fois par 10 secondes** ; le suivi d'un
  lancement ne lit plus rien tant que le jeton est refusé. Un suivi qui s'arrête sans état final
  (fin des paliers, abandon, zone changée) affiche « suivi arrêté, état inconnu ».

## Limites

- Pas d'événements de Make vers Gladys dans cette version (un webhook Make qui appelle Gladys est
  une idée pour plus tard).
- Les zones Celonis de Make ne sont pas proposées.
- Le module ne compte que ses propres lancements ; votre tableau de bord Make montre les vraies
  opérations.

Make et son logo sont des marques de Celonis s.r.o.. Cette intégration est non officielle, sans lien avec Celonis s.r.o. ni approuvée par Celonis s.r.o..
