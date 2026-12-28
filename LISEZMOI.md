# Dashboard

Appli web hébergée sur GitHub Pages, à installer sur Mac et iPhone.

- `index.html` : styles et modèle de la page
- `app.js` : affichage, animations, données et synchro
- `sw.js` : fonctionnement hors connexion. Changer le numéro de `CACHE` à chaque mise à jour.
- `vendor/` : React 18 (licence MIT), polices Bricolage Grotesque et Schibsted Grotesk (licence OFL)

Aucune donnée personnelle n'est dans ce dépôt, qui est public.

## Données

Sur l'appareil (`localStorage`, clés `dashapp:*`), puis table `kv` de Supabase (`user_id`, `key`, `value`, `updated_at`), même compte que Suivi nutrition.
La modification la plus récente gagne, fiche par fiche. `value._t` = heure de la modification en millisecondes (facultatif). Une fiche supprimée vaut `{"del":1}`.

| Clé | Contenu |
| --- | --- |
| `dash:ev:<id>` | événement `{"d":"2027-01-19","t":"15:00","k":"perso","title":"Coiffeur"}`, `k` = `sport`, `cours`, `important` ou `perso` |
| `dash:no:<id>` | note `{"text":"…","done":false,"at":<ms>}` |
| `dash:bu:<id>` | achat `{"name":"Whey","ok":false,"at":<ms>}`, `ok` = commandé |
| `dash:fi:<id>` | entreprise `{"n":"Nom","s":0,"at":"2027-01-04"}`, `s` = 0 à envoyer, 1 envoyée, 2 à relancer, 3 réponse ; `at` = date d'envoi |
| `dash:ex` | exos `{"Push":[…],"Pull":[…],"Legs":[…]}` |
| `dash:mu:<id>` | séance envoyée par le Carnet de muscu `{"d":"2027-01-04","ty":"pull","n":"Pull","ex":[["Rowing machine",1]],"min":35}` |
| `dash:muplan` | exos du Carnet, prioritaires sur `dash:ex` |
| `dash:se:<date>` | séance du jour `{"done":{"Push":["…"]},"last":"Push"}` |

## Ajouter depuis Claude par copier-coller

Coller une ou plusieurs lignes dans le champ du haut :

```
DASH|event|2027-01-19|15:00|perso|Coiffeur
DASH|note|Rappeler le garage
DASH|achat|Whey
DASH|stage|Nom de l'entreprise|1|2027-01-04
DASH|exo|Legs|Presse à cuisses
```
