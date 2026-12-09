# Déploiement sur Cloudflare (phase de test)

Le détecteur tourne sur le compte Cloudflare existant (forfait **Workers Paid**,
qui inclut les Containers). Aucun serveur à louer ni à administrer.

```
Navigateur ──► Cloudflare Access (connexion) ──► Worker « detecteur »
                                                   ├─ interface React (fichiers statiques)
                                                   └─ /api/* ──► Conteneur Python (FastAPI + modèle)
                                                                    └─ (option) relais Gemini dans le Worker
Worker de Brûle la pile ──(service binding, interne)──► DetecteurAPI ──► même conteneur
```

| Élément | Où | Fichier |
|---|---|---|
| Interface | Fichiers statiques du Worker | `frontend/` (construit dans `frontend/dist`) |
| API + modèle | Cloudflare Container `standard-2` (1 vCPU, 6 Gio) | `backend/Dockerfile` |
| Routage, contrôle d'accès, relais Gemini | Worker | `cloudflare/src/index.ts`, `cloudflare/wrangler.jsonc` |
| Connexion | Cloudflare Access (Zero Trust, gratuit jusqu'à 50 personnes) | réglé dans le tableau de bord |

Le conteneur **n'a aucun accès à Internet**. Le modèle est intégré à l'image au moment
de la construction. La seule sortie possible est l'appel à Gemini pour la carte de
vérification, relayé par le Worker, qui y ajoute la clé : la clé n'entre jamais dans
le conteneur.

---

## 1. Prérequis (une seule fois)

Sur votre ordinateur :

1. **Node.js 20 ou plus récent** : https://nodejs.org
2. **Docker Desktop**, lancé pendant le déploiement : `wrangler` construit l'image du
   conteneur sur votre machine avant de l'envoyer à Cloudflare.
3. Une copie du dépôt, sur la branche qui contient le dossier `detecteur/`.

Installez les dépendances :

```bash
cd detecteur/frontend
npm install
```

```bash
cd ../cloudflare
npm install
```

Connectez `wrangler` à votre compte Cloudflare (une fenêtre de navigateur s'ouvre) :

```bash
npx wrangler login
```

## 2. Premier déploiement

Toujours dans `detecteur/cloudflare` :

```bash
npm run deploy
```

Cette commande :

1. construit l'interface (`frontend/dist`) ;
2. construit l'image Docker : environ 10 à 15 minutes la première fois, car elle
   télécharge PyTorch et le modèle (environ 1,5 Go). Les fois suivantes, seules les
   couches modifiées sont refaites ;
3. envoie l'image dans le registre privé de Cloudflare ;
4. publie le Worker sur `detecteur.brulelapile.ca`. L'enregistrement DNS est créé
   automatiquement, car le domaine est déjà sur votre compte.

Après le premier déploiement, Cloudflare met quelques minutes à préparer le conteneur.

> Si Docker Hub refuse le téléchargement de l'image de base (erreur 429), relancez
> plus tard, ou remplacez la première ligne `ARG BASE_IMAGE=…` du Dockerfile par
> `ARG BASE_IMAGE=mirror.gcr.io/library/python:3.12-slim`.

À ce stade, l'API répond **403 « Accès refusé »** : c'est voulu. Tant que l'étape 3 n'est
pas faite, personne ne peut l'utiliser.

## 3. Protéger l'accès (Cloudflare Access)

Les noms de menus peuvent varier légèrement selon les mises à jour du tableau de bord.

1. Tableau de bord Cloudflare → **Zero Trust**. La première fois, choisissez un nom
   d'équipe (par ex. `brulelapile`) et le forfait **Free**.
2. **Access → Applications → Add an application → Self-hosted**.
   - Application domain : `detecteur.brulelapile.ca`
   - Policy : action **Allow**, règle **Emails**, avec votre adresse courriel
     (ajoutez celles des testeurs plus tard).
   - Identity provider : **One-time PIN** (un code reçu par courriel ; rien à
     configurer).
3. Ouvrez l'application créée et copiez l'**Application Audience (AUD) Tag**.
4. Dans `cloudflare/wrangler.jsonc`, remplissez :

   ```jsonc
   "ACCESS_TEAM": "brulelapile",   // votre nom d'équipe Zero Trust
   "ACCESS_AUD": "collez-ici-le-tag-AUD",
   ```

5. Redéployez :

   ```bash
   npm run deploy
   ```

Le Worker vérifie lui-même la signature du jeton Access à chaque appel à l'API : même
si la règle Access était supprimée par erreur, l'API resterait fermée.

## 4. Essayer

1. Ouvrez https://detecteur.brulelapile.ca et entrez le code reçu par courriel.
2. Collez un texte d'au moins 80 mots, puis lancez **Analyser**.
3. **Premier appel après une pause** : le conteneur s'endort après 10 minutes sans
   requête. Le réveil (démarrage plus chargement du modèle) prend environ 30 à 60
   secondes. Les appels suivants sont normaux.

État du service, sans texte d'élève :

```bash
curl -s https://detecteur.brulelapile.ca/api/health
```

(Cet appel passe aussi par Access : utilisez plutôt le navigateur une fois connecté.)

## 5. (Option) Carte de vérification avec Gemini

Sans cette étape, la carte est désactivée et **aucun texte ne quitte Cloudflare**.

Avec elle, le texte de l'élève est envoyé à Google (Gemini) pour rédiger les quatre
questions. L'interface l'indique (« données envoyées hors de la machine »).

1. Enregistrez la clé comme secret : elle est saisie au clavier, jamais écrite dans un
   fichier.

   ```bash
   npx wrangler secret put GEMINI_API_KEY
   ```

2. Dans `wrangler.jsonc`, indiquez un modèle Gemini actuel (voir la documentation de
   Google) :

   ```jsonc
   "LLM_MODEL": "nom-du-modele-gemini",
   ```

3. Redéployez :

   ```bash
   npm run deploy
   ```

   Le conteneur reçoit ses réglages à son démarrage : la carte s'active au prochain
   réveil, au plus tard 10 minutes après la dernière requête.

Pour désactiver la carte, videz `LLM_MODEL` et redéployez, ou supprimez le secret :

```bash
npx wrangler secret delete GEMINI_API_KEY
```

## 6. Surveiller, arrêter

| Action | Commande |
|---|---|
| Journaux en direct (sans contenu des textes) | `npx wrangler tail` |
| État des conteneurs | `npx wrangler containers list` |
| Tout supprimer (Worker, conteneur, image) | `npx wrangler delete` |

**Coût.** Le Worker et Access n'ajoutent rien au forfait. Le conteneur est facturé à
l'usage, seulement quand il est éveillé, au-delà d'une part incluse chaque mois. Avec
`standard-2`, chaque heure éveillée consomme 6 Gio-heures de mémoire. Suivi : tableau de
bord → **Manage account → Billing**.

**Plus rapide.** Dans `wrangler.jsonc`, remplacez `"instance_type": "standard-2"` par
`"standard-3"` (2 vCPU, 8 Gio). Les analyses sont plus rapides, et l'heure éveillée
coûte plus cher.

## 7. Intégration future à Brûle la pile

Le Worker expose un point d'entrée interne, `DetecteurAPI`. Le Worker de Brûle la pile
l'appelle directement, sans passer par Internet ni par Access.

Dans le `wrangler.jsonc` de Brûle la pile :

```jsonc
"services": [
  { "binding": "DETECTEUR", "service": "detecteur", "entrypoint": "DetecteurAPI" }
]
```

Puis, dans son code :

```ts
const resultat = await env.DETECTEUR.analyze({ text, genre: "academic" });
const carte = await env.DETECTEUR.verificationQuestions({ text, grade_level: "Secondary 5" });
```

Les corps sont identiques à ceux de `POST /api/analyze` et
`POST /api/verification-questions`. Les clés d'accès, les soldes de pages et la
facturation restent gérés par Brûle la pile.

Avant une ouverture au public, il faudra au minimum :

- plusieurs instances de conteneur (`max_instances` et répartition de charge) ;
- une limite de requêtes par client ;
- l'interface d'analyse complète.

## 8. Confidentialité (à relire avant d'ouvrir à d'autres personnes)

- **Aucun texte n'est journalisé** : ni par le Worker, ni par le backend.
- **Région** : `"constraints": { "regions": ["ENAM"] }` place le conteneur dans l'est
  de l'Amérique du Nord. Cloudflare ne propose pas de région « Canada seulement » pour
  les conteneurs : le traitement peut avoir lieu aux États-Unis.
- **Gemini** (si activé) : le texte est traité par Google.
- **Loi 25 (Québec)** : un transfert de renseignements personnels hors du Québec exige
  une évaluation des facteurs relatifs à la vie privée. Pour la phase de test, utilisez
  des textes sans nom ni renseignement identifiant.

## 9. Ce qui n'a pas pu être vérifié avant la mise en ligne

Testé localement, dans les conditions d'une instance `standard-2` (1 processeur,
6 Go, aucun réseau) :

- l'image fait 2,8 Go décompressée, 1,4 Go compressée ;
- le port s'ouvre en environ 4 secondes ;
- les deux détecteurs fonctionnent hors ligne, avec leur calibration ;
- une analyse d'environ 200 mots prend 5,5 secondes et utilise 2,3 Go de RAM ;
- la configuration `wrangler` est acceptée et le Worker se compile.

Ces trois points dépendent du compte réel et seront à confirmer au premier essai :

1. Le déploiement lui-même (`npm run deploy`) : envoi de l'image et création du
   conteneur.
2. Le relais Gemini (`http://gemini.internal`, intercepté par le Worker).
3. La vérification du jeton Access (étape 3).

En cas d'erreur, envoyez la sortie de `npm run deploy` ou de `npx wrangler tail`.
