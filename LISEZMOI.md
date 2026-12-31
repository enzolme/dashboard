# Dashboard

Appli web hébergée sur GitHub Pages, à installer sur Mac et iPhone. Quatre pages : Jour, Agenda, Courbes, Listes.

- `index.html` : styles
- `app.js` : données, synchro, affichage, transition en points
- `sw.js` : fonctionnement hors connexion. Changer le numéro de `CACHE` à chaque mise à jour.
- `serveur/` : fonction Supabase `dash-notif` qui envoie les notifications (appelée chaque minute par la base)
- `vendor/` : React 18 (licence MIT), police Geist (licence OFL)

Aucune donnée personnelle n'est dans ce dépôt, qui est public.

## Données

Sur l'appareil (`localStorage`, clés `dashapp:*`), puis table `kv` de Supabase (`user_id`, `key`, `value`, `updated_at`), même compte que Suivi nutrition. Le temps réel de Supabase prévient l'appli à chaque changement ; une vérification toutes les 20 s sert de secours.
La modification la plus récente gagne, fiche par fiche. `value._t` = heure de la modification en millisecondes (facultatif). Une fiche supprimée vaut `{"del":1}`.

| Clé | Contenu |
| --- | --- |
| `dash:ev:<id>` | événement `{"d":"2027-01-19","t":"15:00","e":"16:00","k":"perso","title":"Coiffeur"}`. `k` = `sport`, `cours`, `important`, `perso`. `t` vide = journée entière. Répétition facultative : `r` = `d`, `w`, `2w` ou `m`, `u` = dernier jour, `x` = jours retirés de la série. `al` facultatif = rappel en plus, en minutes avant ; la notification reste alors affichée là où l'appareil le permet |
| `dash:no:<id>` | tâche `{"text":"…","done":false,"at":<ms>,"d":"2027-01-19"}`, `d` facultatif : la tâche apparaît ce jour-là dans l'agenda |
| `dash:bu:<id>` | achat `{"name":"Whey","ok":false,"at":<ms>}`, `ok` = commandé |
| `dash:fi:<id>` | entreprise `{"n":"Nom","s":1,"at":"2027-01-04","re":"2027-01-14","w":"note"}`, `s` = 0 à envoyer, 1 envoyée, 3 réponse, 4 refus ; `at` = date d'envoi ; `re` = date de relance (10 jours après l'envoi par défaut) |
| `dash:co:<date>` | compléments cochés ce jour-là `{"o3":1,"vi":1,"cr":0}` : oméga-3, vitamines, créatine. N'agit pas sur Suivi nutrition |
| `dash:nf` | notifications `{"lead":30,"am":"08:00"}` : minutes avant un événement, heure du récap |

Lecture seule : `nt:day-<date>` (repas, poids), `nt:supps` (compléments comptés dans les calories) et `nt:settings` de Suivi nutrition.

## Ajouter depuis Claude par copier-coller

Coller une ou plusieurs lignes dans le champ « À faire » :

```
DASH|event|2027-01-19|15:00-16:00|perso|Coiffeur
DASH|event|2027-01-11|09:00-12:00|cours+w|Marketing
DASH|note|Rappeler le garage|2027-01-12
DASH|achat|Whey
DASH|stage|Nom de l'entreprise|1|2027-01-04
```

## Notifications

Chaque appareil activé a une ligne dans `push_subs` (sa propre adresse d'envoi et son fuseau horaire). Les clés d'envoi sont dans `private.push_conf`, jamais dans ce dépôt. `private.push_sent` évite d'envoyer deux fois la même. Si les règles de répétition changent dans `Ev.hits`, changer aussi `hits` dans `serveur/notif.js`.
