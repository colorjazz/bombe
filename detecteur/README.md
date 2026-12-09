# Détecteur de texte IA (FR / EN), local et open source

Application auto-hébergée qui estime si un texte a été généré par IA. Un **jury**
de détecteurs indépendants vote. Chaque juré expose son score brut, son score
calibré, son poids et son explication.

> Aucun détecteur n'est fiable à 100 %. Le résultat est un faisceau d'indices, pas
> une preuve, et ne doit jamais être le seul élément d'une décision (notamment
> pour un travail scolaire).

## État d'avancement

| Étape | Contenu | État |
|---|---|---|
| 1 | Socle FastAPI, détection du matériel, contrat JSON, registre des jurés | fait |
| 2 | Pré-vérification forensique + nettoyeur PDF + extraction .txt/.docx/.pdf | fait |
| 3 | Jurés stylométrie et Fast-DetectGPT, outil de calibration | fait (calibré sur corpus publics HC3 ; à recalibrer sur des travaux d'élèves) |
| 4 | Binoculars, classifieurs supervisés, juré sloptotal | à venir |
| 5 | Frontend React + Vite + TypeScript + Tailwind v4 | en cours (carte de vérification faite) |
| 5b | Carte de vérification orale « 2 minutes » | fait |
| 6 | Corpus FR + fine-tuning mDeBERTa ; ImBD (textes retouchés) | à venir |
| 7 | Mise en ligne sur Cloudflare (Worker + Container + Access) | prêt, phase de test : voir [DEPLOIEMENT.md](DEPLOIEMENT.md) |

## Installation du backend

Prérequis : Python 3.10 ou plus récent.

```bash
cd detecteur/backend
python -m venv .venv
source .venv/bin/activate          # Windows : .venv\Scripts\activate
pip install -e ".[dev]"
```

Moteurs neuronaux (PyTorch + Transformers). Sur un ordinateur sans carte NVIDIA,
la version « CPU » de PyTorch est bien plus légère (~200 Mo au lieu de ~3 Go) :

```bash
pip install torch --index-url https://download.pytorch.org/whl/cpu
pip install -e ".[ml]"
```

Téléchargement unique des modèles (~1 Go), ensuite tout fonctionne hors ligne :

```bash
python -m scripts.download_models
```

Lancement (écoute sur la machine locale uniquement) :

```bash
uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Documentation interactive de l'API : http://127.0.0.1:8000/docs

Tests :

```bash
pytest
```

## Jurés

| Juré | Méthode | Langues | Poids | Coût |
|---|---|---|---|---|
| Stylométrie | régularité des phrases, tournures et connecteurs typiques des IA, uniformité des paragraphes | FR/EN | 0,7 | instantané |
| Fast-DetectGPT | courbure de probabilité conditionnelle (Bao et al., ICLR 2024) avec `Qwen/Qwen2.5-0.5B` | FR/EN | 1,5 | ~1 s / 200 mots sur CPU |

Le poids de chaque juré est ajusté par le profil de genre (le profil L2 réduit
notamment la stylométrie et Fast-DetectGPT, sensibles à l'écriture en langue
seconde).

Fast-DetectGPT a un angle mort connu : un texte généré avec une « température »
élevée (échantillonnage très aléatoire) lui paraît humain. Les jurés suivants
(Binoculars, classifieurs supervisés) servent aussi à couvrir ce cas.

## Calibration

Un score calibré de 74 signifie : « plus typique d'une IA que 74 % des textes
humains de référence de même langue et de même genre ». Il faut pour cela un
corpus de textes humains :

```bash
python -m scripts.build_calibration --lang fr --genre academic \
    --human corpus/fr/academique/humain/ --ai corpus/fr/academique/ia/ \
    --corpus-name "Travaux d'étudiants 2015-2021"
```

- `--human` : au moins 200 textes de 150 mots ou plus, écrits **avant 2022** ;
  un dossier de `.txt` ou un `.jsonl` (`{"text": ...}` par ligne) ;
- `--ai` (facultatif) : textes générés sur les mêmes sujets. Le script affiche
  alors l'AUROC et le taux de détection à 1 % et 5 % de faux positifs.

Tant qu'aucun fichier de calibration n'existe pour une langue et un genre, le
juré utilise une correspondance **provisoire** : le résultat le signale
(`"calibration": "provisional"`) et la confiance reste plafonnée à « faible ».

## Matériel

Le profil est choisi automatiquement (`hardware_profile: auto` dans
`config/settings.yaml`) selon la mémoire vive disponible et la présence d'une
carte graphique NVIDIA (CUDA) :

| Profil | Mémoire | Moteurs |
|---|---|---|
| light | ~4 Go | stylométrie, Fast-DetectGPT 0.5B, classifieurs int8 |
| standard | ~8 Go | + Binoculars (paire 0.5B) |
| full | 16 Go ou GPU 8 Go | + Binoculars (paire 1.5B) |

`GET /api/health` indique le profil et le processeur (CPU/GPU) retenus.

## API

| Méthode | Route | Rôle |
|---|---|---|
| GET | `/api/health` | matériel détecté, profil |
| GET | `/api/profiles` | profils de seuils Général / Académique / L2 |
| GET | `/api/jurors` | jurés installés et disponibilité |
| POST | `/api/extract` | fichier .txt/.md/.docx/.pdf → texte |
| POST | `/api/clean` | forensique + nettoyage, journal des corrections |
| POST | `/api/analyze` | analyse complète (contrat `overall_score`, `verdict`, `confidence`, `caveats`, `jurors`, `heatmap`) |

### Nettoyage pré-analyse

La forensique s'exécute sur le texte **brut** ; le nettoyage ensuite :

- caractères invisibles, contrôles bidi, traits d'union conditionnels ;
- glyphes de ligature (`ﬁ` → `fi`) et ligatures brisées
  (`infi rmière` → `infirmière`, `qualifi é` → `qualifié`, `of fi ce` → `office`) ;
- homoglyphes cyrilliques/grecs dans les mots latins ;
- césures de fin de ligne (`infir-⏎mière` → `infirmière`, mais `porte-monnaie` conservé) ;
- lignes coupées des PDF recollées, paragraphes et listes conservés ;
- espaces manquantes (`fin.Le`, `patienteLa`) et mots collés (`lapatiente`).

Chaque correction n'est appliquée que si elle produit un mot attesté (lexique
`wordfreq`, hors ligne). Elle porte un identifiant stable : on peut la refuser
en renvoyant cet identifiant dans `rejected_changes`, ou désactiver un type
entier dans `disabled_rules`.

Les espaces insécables de la typographie française (devant `; : ! ?`, dans
`« »`, `10 000`, `5 km`) ne sont **pas** signalées comme suspectes.

## Carte de vérification orale (« 2 minutes »)

Plutôt que de s'en remettre à un pourcentage, l'enseignant obtient quatre questions
à poser à l'élève pour vérifier qu'il maîtrise son propre texte : vocabulaire,
reformulation, démarche, transfert (« et si… »). Chaque question cite un extrait
exact du texte, avec les indices d'une réponse appropriée et les signaux à
approfondir. Un rappel d'équité (15 à 20 secondes de réflexion, réponse écrite
possible) figure sur chaque carte.

`POST /api/verification-questions` : `{"text", "grade_level", "flagged_paragraphs"?}`.
Le serveur détecte la langue, vérifie que chaque extrait cité existe vraiment dans
le texte (sinon nouvelle tentative), et indique si le texte a quitté la machine.

Fournisseur du modèle (variables d'environnement) :

| `LLM_PROVIDER` | Où va le texte | Réglages |
|---|---|---|
| `ollama` (défaut) | reste sur la machine | `ollama pull qwen2.5:7b` ; `OLLAMA_URL` (local uniquement) |
| `anthropic` | Anthropic (cloud) | `pip install -e ".[llm-cloud]"`, puis `ant auth login` ou `ANTHROPIC_API_KEY` |
| `gemini` | Google (cloud) | `GEMINI_API_KEY` et `LLM_MODEL` obligatoires |
| `none` | — | génération désactivée |

`GET /api/llm` indique le fournisseur actif : l'interface l'affiche **avant** la
génération. Les fournisseurs cloud envoient le texte de l'élève hors de la
machine : vérifiez que c'est permis par votre établissement.

## Frontend

```bash
cd detecteur/frontend
npm install
npm run dev        # http://127.0.0.1:5173, l'API est relayée vers le port 8000
```

## Mise en ligne

Sur Cloudflare (forfait Workers Paid) : le Worker sert l'interface et relaie l'API vers
un conteneur Python sans accès Internet, derrière Cloudflare Access. Image Docker :
`backend/Dockerfile`. Marche à suivre complète : [DEPLOIEMENT.md](DEPLOIEMENT.md).

## Confidentialité

- En local : tout s'exécute sur la machine ; aucune API tierce.
- En ligne (Cloudflare) : voir les limites de région et la Loi 25 dans [DEPLOIEMENT.md](DEPLOIEMENT.md#8-confidentialité-à-relire-avant-douvrir-à-dautres-personnes).
- Le texte analysé n'est ni journalisé ni stocké.
- Une fois les modèles téléchargés, Hugging Face fonctionne en mode hors ligne.
- Le juré sloptotal, quand il est activé, n'interroge qu'un conteneur local.
