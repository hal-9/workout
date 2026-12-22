# Roadmap P1–P5 · Stand

Basis `3f13b4d`, Zweig `feature/lilief-roadmap` (nur lokal, nicht gepusht, nicht ausgerollt). Letzte Prüfung: 22.12.2026.

**Nächster Schritt:** Kurzbefehl auf einem iPhone bauen und die Geräteabnahme in
[apple-health-shortcut.md](apple-health-shortcut.md#7-geräteabnahme-offen) abhaken. Bis dahin keine Freigabe für iPhone-Funktionen.

## Prüfungen

Frischer Klon, `npm ci`, Node 22.17.1. Danach wurden aus `Heute.jsx` noch zwei Komponenten herausgelöst; Frontend, Lint und
Browser-Tests liefen danach erneut (Node 24).

| Befehl | Ergebnis |
|---|---|
| `npm test -w backend` | 577 bestanden (Ausgangsstand 486) |
| `npm test -w frontend` | 168 bestanden (Ausgangsstand 148) |
| `npm run lint -w frontend` | keine Fehler, Warnungen |
| `npm run build -w frontend` | erfolgreich |
| `npm run test:e2e -w frontend` | 24 bestanden: 22 Chromium, 2 WebKit-Emulation |
| `git diff --check` | sauber |

Baseline: Tests waren grün. Die ungenutzte Variable `y` in `progressionView.js` und die meisten Fast-Refresh-Warnungen gab es
schon vorher. Build und `git diff --check` wurden vor den Änderungen nicht einzeln festgehalten.

WebKit-Emulation prüft nur Layout und Dialoge. Sie ersetzt kein echtes iPhone.

Browser-Tests einmalig vorbereiten: `npx playwright install chromium webkit`.

## Pakete

| ID | Status | Wichtigste Pfade | Tests | Offen |
|---|---|---|---|---|
| P1.1 Abschluss sichern | umgesetzt, getestet | `frontend/src/offlineQueue.js` | `offlineQueue.finish.test.js`, `e2e/training.spec.js` | iPhone im Funkloch |
| P1.2 Eine Terminlogik | umgesetzt, getestet | `backend/src/planV2Sessions.js`, `frontend/src/lib/usePlanSchedule.js` | `pausesAndSlots.test.js`, `scheduleViews.test.jsx` | – |
| P1.3 Heute, Notizen, Restzeit | umgesetzt, getestet; Aufteilung von `Heute.jsx` nur teilweise | `components/heute/*`, `shared/sessionFit.js`, `routes/exerciseNotes.js` | `sessionFit.test.js`, `budgetAndNotes.test.js`, e2e | siehe Restpunkte |
| P1.4 Pausen, Rückkehr | umgesetzt, getestet | `backend/src/planPauses.js`, `PauseDialog.jsx` | `pausesAndSlots.test.js`, e2e | – |
| P2.1 Private Tageswerte | umgesetzt, getestet | `shared/healthMetrics.js`, `backend/src/health.js` | `health.test.js` | – |
| P2.2 Import mit Schreibzugang | umgesetzt, getestet | `routes/health.js`, `PrivacyDialog.jsx` | `health.test.js`, `ownership.test.js`, e2e | – |
| P2.3 iPhone-Brücke | Anleitung und Simulator fertig, Simulator gegen lokalen Server getestet | `docs/apple-health-shortcut.md`, `backend/scripts/*` | `healthPayload.test.js` | **extern offen:** ganze Geräteabnahme |
| P2.4 Heute-Karte | umgesetzt, getestet | `HealthCard.jsx`, `HealthDayDialog.jsx` | `lib/health.test.js`, e2e | – |
| P3.1 Ziele, Trends | umgesetzt, getestet; Fotos nicht enthalten | `shared/trends.js`, `goals.js`, `TrendAreas.jsx` | `progressPhase3.test.js`, e2e | Fortschrittsfotos als eigene Erweiterung |
| P3.2 Checkpoints | umgesetzt, getestet | `checkpoints.js`, `CheckpointDialog.jsx` | `progressPhase3.test.js`, e2e | – |
| P3.3 Wochenbericht | umgesetzt, getestet | `weekReport.js`, `scheduler.js`, `Woche.jsx` | `progressPhase3.test.js`, `push.test.js`, e2e | echter Push auf Gerät |
| P4.1 Zeitbudget | umgesetzt, getestet | `shared/sessionFit.js`, `sessionBudget.js`, `BudgetDialog.jsx` | `sessionFit.test.js`, `budgetAndNotes.test.js`, e2e | – |
| P4.2 Erholung | umgesetzt, getestet | `shared/recovery.js`, `ReadinessDialog.jsx` | `phase45.test.js`, e2e | – |
| P4.3 Mahlzeiten | umgesetzt, getestet | `shared/meals.js`, `routes/meals.js`, `Mahlzeiten.jsx` | `phase45.test.js`, e2e | – |
| P4.4 Coach, Folgeblock | umgesetzt, getestet ohne echte KI | `coach.js`, `nextBlock.js`, `NextBlockDialog.jsx` | `phase45.test.js`, `evaluation.test.js`, e2e | **extern offen:** ein echter Gemini-Aufruf |
| P5.1 Meilensteine | umgesetzt, getestet | `shared/milestones.js`, `milestones.js` | `phase45.test.js` | – |
| P5.2 Challenges | umgesetzt, getestet | `challenges.js`, `ChallengeSection.jsx` | `phase45.test.js`, e2e mit drei Konten | – |
| P5.3 Jahresrückblick, Reisen | umgesetzt, getestet | `wrapped.js`, `travel.js`, `TravelDialog.jsx` | `phase45.test.js`, e2e | Teilen-Dialog auf iOS |
| P5.4 Native Erweiterung | Entwurf und Datenvertrag fertig | `docs/native-companion.md`, `backend/scripts/healthPayload.js` | `healthPayload.test.js` | **extern offen:** kein iOS-Projekt vorhanden, Gerätearbeit nicht begonnen |

## Migrationen

Nur neue Tabellen, keine alte Datei geändert: `016_pauses_and_notes`, `017_session_budget`, `018_health`,
`019_goals_checkpoints`, `020_coaching`, `021_motivation`. `migrate.test.js` prüft leere Datenbank, Upgrade einer erfundenen
v1/v2-Datenbank (alte Zeilen unverändert) und den zweiten Start.

## Entscheidungen

1. **Weniger Daten an die KI (geändertes Verhalten).** Session-Notizen, Tagesform und Körpergewicht gehen nur noch nach Zustimmung an Gemini. Vorher gingen sie immer mit. Die Auswertung nach dem Workout bleibt an, bis jemand sie ausschaltet.
2. **Abschluss mit 409** heißt „anderswo verworfen“ und ist ein Konflikt. Bereits beendete Einheiten beantwortet der Server mit 200.
3. **Alte Warteschlangen-Einträge ohne Konto** werden gezeigt und nie automatisch gesendet.
4. **Unmögliches Zeitbudget:** Die App nennt die ehrliche Mindestdauer. 15–20 min vor dem Start nutzt das vorhandene Kurzprogramm.
5. **Challenges und Meilensteine** werden beim Lesen aus den Workouts abgeleitet. Doppelte Zustellung oder späteres Verwerfen kann nichts doppelt zählen. Meilensteine lösen nie Push aus.
6. **Zeitversatz im Import:** `observed_at` akzeptiert auch `+01:00`, weil iOS so formatiert.

## Restpunkte

- `Heute.jsx` ist mit 1873 Zeilen weiter groß. Dialoge, Übungsliste, Cooldown, Notiz und Modi sind ausgelagert. Zustand und Vorschau liegen noch zusammen; eine Trennung in Hooks steht aus.
- Der Datenexport enthält wie bisher nicht: Trainingsvorschläge-Status, Laufstufen, gesperrte Gewichte. Verbindungen und Challenge-Zahlen sind bewusst nicht enthalten.
- Der JS-/Offline-Paketumfang beträgt rund 2,4 MB.

## Lokal starten

```bash
npm ci
# Terminal 1: leere eigene Datenbank unter backend/data/lokal.db
DATABASE_PATH=./data/lokal.db SESSION_SECRET=nur-lokal REGISTER_INVITE_CODE=lokal npm run dev:backend
# Terminal 2
npm run dev:frontend
```

Mit dem Code `lokal` registrieren. Ohne `GEMINI_API_KEY` und VAPID-Schlüssel laufen Bericht, Coach-Regeln und Training trotzdem.
Beispielanfrage und Simulator: [apple-health-shortcut.md](apple-health-shortcut.md).

## Release

1. Sicherung ziehen: `sqlite3 app.db ".backup app-vor-roadmap.db"`.
2. Für einen vorsichtigen Start in `deploy/.env`: `FEATURE_HEALTH_IMPORT=off`, `FEATURE_COACHING=off`, `FEATURE_CHALLENGES=off`.
3. Ausrollen. Migrationen laufen beim Start.
4. Prüfen: Anmelden, laufendes Workout, ein Satz, Abschluss, Kalender.
5. Schalter einzeln entfernen (leer = an).

## Rollback

- **Zuerst Schalter auf `off`.** Neue Schreibzugriffe enden mit 503. Lesen, Export, Löschen und Widerrufen gehen weiter.
- **Alte Version:** `3f13b4d` läuft auf der migrierten Datenbank. Geprüft mit einer erfundenen Datei: alt anlegen → neu migrieren und Workout starten → alt abschließen, Export, Fortschritt. Die neuen Tabellen bleiben unberührt liegen.
- Die alte Version kennt Pausen, Kürzungen und Reisen nicht und zeigt pausierte Termine wieder als offen.
- Offene Offline-Einträge neuer Art (z. B. ein wartender Abschluss) vor dem Rollback synchronisieren. Dieser Fall ist nicht getestet.
- **Wiederherstellung** nur aus der Sicherung und zuerst auf einer Kopie. Geprüft mit einer Testkopie: Integrität ok, Zeilenzahlen gleich.

## Geräteabnahme (alles offen)

- [ ] Installierte PWA auf dem iPhone aktualisiert sich von der alten Version
- [ ] Flugmodus: Satz, App beenden, öffnen, abschließen, Netz an → genau ein Abschluss
- [ ] Restzeit und Intervall nach Bildschirmsperre
- [ ] Safe Areas, Tastatur in Dialogen, größte Systemschrift, VoiceOver
- [ ] Push und Teilen-Dialog
- [ ] Kurzbefehl nach eigener Checkliste
