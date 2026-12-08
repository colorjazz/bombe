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
| 3 | Jurés stylométrie et Fast-DetectGPT, calibration | à venir |
| 4 | Binoculars, classifieurs supervisés, juré sloptotal | à venir |
| 5 | Frontend React + Vite + TypeScript + Tailwind v4 | à venir |
| 6 | Corpus FR + fine-tuning mDeBERTa ; ImBD (textes retouchés) | à venir |

## Installation du backend

Prérequis : Python 3.10 ou plus récent.

```bash
cd detecteur/backend
python -m venv .venv
source .venv/bin/activate          # Windows : .venv\Scripts\activate
pip install -e ".[dev]"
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

## Confidentialité

- Tout s'exécute localement ; aucune API tierce.
- Le texte analysé n'est ni journalisé ni stocké.
- Une fois les modèles téléchargés, Hugging Face fonctionne en mode hors ligne.
- Le juré sloptotal, quand il est activé, n'interroge qu'un conteneur local.
