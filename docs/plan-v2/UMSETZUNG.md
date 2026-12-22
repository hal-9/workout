# Plan v2 – Umsetzung

Stand: 22.12.2026, Branch `feature/plan-v2` → `main`. Grundlage: `HANDOVER.md`, `foundation.v2.json` (Golden Fixture, unverändert), `foundation.schema.json`, `check.py`.

## Was neu ist

**Gemeinsamer Vertrag (`shared/`)**
- `planV2.js`: striktes Zod-Schema für v2 inkl. der semantischen Regeln aus `check.py` (deutsche Meldungen mit Pfad). `parsePlan()` verzweigt nach `schema_version`; unbekannte Versionen und v1-Pläne mit v2-Feldern → 422.
- `planCalendar.js`: Kalender in Europe/Berlin über Tagesnummern (DST-sicher), Slots, Checkpoints, Blöcke, `resolveSession()` – dieselbe Funktion für Vorschau im Client und Neuberechnung beim Start auf dem Server.
- `progressionV2.js`: double (nächstes vorhandenes Hantelgewicht, großer Sprung markiert, kein erfundenes 17,5 kg), reps/assistance nur Hinweis, hold/carry +5 s bis `max_seconds`, danach Last beim Tragen.

**Backend**
- Migration `015_plan_v2.sql` (additiv, Bestandsdaten bleiben): `plan_schedules` (Vormerkung/Revisionen), Session-Felder (`scheduled_date`, `training_week`, `mode`, `resolved_json`, `client_request_id`, `revision_group`), Set-Felder (`load_kg`, `band_label`, `distance_m`), `exercise_rpe` mit nullable RPE (RIR 0 ≠ unbekannt), `interval_progress`, `interval_stages`, `measurements`, `users.companion_goals_json`.
- `POST /plan`: v1 und v2; zukünftiger Start → vorgemerkt, alter Plan bleibt bis lokaler Mitternacht aktiv; zweite Vormerkung 409, `?replace=1`; identischer Retry idempotent; Bearbeiten über `?revision_of=` (Snapshot laufender Sessions bleibt). `GET /plan/schedule`, `GET /plan/export`, `DELETE /plan/pending`.
- Sessions je Termin (`plan_id` + `scheduled_date` + `day_key` + `mode`), eindeutig per DB-Index, Retry über `client_request_id`, parallele Starts ergeben eine Session. Vorziehen/Nachholen nur innerhalb der laufenden Woche. `POST /sessions/:id/resolve` (Modus/Variante vor dem ersten Satz), `POST /sessions/:id/interval` (seq-geschützt). Abschluss bestätigt vollständig gelaufene Intervallstufen.
- `GET/PUT /measurements/:datum` (freiwillig, null = unbekannt), `PUT /me/companion-goals` (Schrittziele, keine Trainingstermine). `/export` enthält den v2-Plan ohne Laufzeitfelder und die Messungen.
- Alter Client (ohne Header `X-Plan-Schema: 2`) darf einen v2-Plan nicht per v1 überschreiben → 409. Feature-Flag `PLAN_V2_WRITES=off` sperrt v2-Schreibzugriffe (503), Lesen bleibt.

**Frontend**
- Heute: Termin der Woche mit Woche x/12, erledigt n/4, Terminauswahl der Woche, Modus normal/leicht/kurz vor dem ersten Satz (danach gesperrt, kein Auto-Start), geplante Alternative als Umschalter, Reihenfolge wie im Plan, Mobilität/Cooldown am Schluss als Cooldown-Block, Pause erst nach beiden Seiten und nicht nach dem letzten Satz, RIR 0–5 oder „?“, Intervall-Timer (Lauf/Geh, Runde, Restzeit, Pause, Beenden, Rekonstruktion aus Endzeit), Last je Hand beim Tragen, Fortsetzen aus dem gecachten Snapshot.
- Offline-Queue: Intervall- und RIR-Ereignisse mit stabiler `event_id`, Abschluss immer zuletzt, nutzergetrennt.
- Plan: v2-Import mit Vorschau (Zeitraum, 4 Tage, 48 Termine, Ausstattung, Hanteln), Vormerkungskarte mit Export/Löschen, Editor ohne Feldverlust, KI-Prompt v2 aus den Shared-Konstanten (v1-Prompt bleibt).
- Fortschritt: kompakte v2-Karte (Woche, Termine, nächste Handlung, Checkpoints 24.01./21.02./21.03.2027), Messprotokoll, Schrittziele 6500/7000/7500/8000 je zwei Wochen, danach 8000–10000. Vorschläge: Hinweise ohne Übernahme, großer Sprung mit „Beibehalten“.

## Tests (tatsächlich ausgeführt)

| Prüfung | Ergebnis |
| --- | --- |
| Backend `npm test` (Vitest + Supertest) | 41 Dateien, 486 Tests grün – v1-Suite unverändert grün |
| davon `planV2.test.js` | Golden Fixture deep-equal, 45 Korpusfälle, Kalender/DST, resolveSession |
| davon `planV2Api.test.js` | 26 API-Abnahmetests: Vormerkung, Umschalten 22:59:59Z/23:00:00Z, alle Negativfälle 422 ohne Teilschreibvorgänge, parallele Starts, Retry, fremde plan_id, short-Dienstag, Intervall-seq/Stufe/Abbruch, Koffertragen 10 kg/einseitig, RIR 0 vs. null, 10→15 großer Sprung, 15 kg ohne Erfindung, Snapshot nach Edit, day_key-Regression, alter Client 409, Flag 503, Messungen, Export |
| Frontend `vitest` | 22 Dateien, 148 Tests grün (Editor-Roundtrip der Fixture, Queue doppelt zustellen, Timer, Phasen, Prompt) |
| `vite build`, `oxlint` | ok |
| `check.py` / `corpus_check.py` (Referenz, nur Entwicklung) | OK, 45 Fälle |
| Browser 375 px (lokaler Testserver mit Test-Uhr 29.12.2026) | Heute v2: Start, Intervall pausieren + Reload stellt Zustand wieder her, einseitige Sätze ohne Pause zwischen den Seiten, Sperre nach erstem Satz, Kurzprogramm, Terminauswahl; Plan und Fortschritt ohne horizontales Überlaufen |

## Migration

`015_plan_v2.sql` läuft beim Serverstart automatisch in einer Transaktion (`migrate.js`). Nur additive Änderungen; `exercise_rpe` wird mit allen Zeilen umkopiert. Es wurde nichts deployt und keine Produktivdaten verändert.

## Bekannte Lücken

- Kein Test auf echtem iOS-Gerät (Hintergrundwechsel nur über Endzeit-Rekonstruktion und Reload im Browser geprüft).
- „Intensive Samstagsintervalle“ werden im Leicht-Modus über den Schlüssel `samstag` erkannt (`LIGHT_SKIPPED_INTERVALS`), weil das Schema kein Feld dafür hat.
- v2-Editor: keine strukturellen Änderungen (Tage/Übungen hinzufügen, verschieben, Typ/Regel/Phase, Alternativen, Blöcke, Intervalle, `timed_targets`). Dafür fehlt das atomare Umbenennen von Referenzen; Änderungen dieser Art über Export → Bearbeiten → Import.
- Import-Vorschau listet die Ausstattung, gleicht sie aber nicht mit vorhandenem Nutzerinventar ab.
- Alternativen werden über einen Umschalter gewählt, nicht als erster Eintrag im Tausch-Sheet. Tauschen ist bei v2 nur vor dem ersten Satz möglich.
- Bandkennung (`band_label`) wird gespeichert und exportiert, hat aber noch kein eigenes Eingabefeld.
