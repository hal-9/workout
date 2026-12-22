# Tageswerte per iOS-Kurzbefehl

YAZIO → Apple Health → persönlicher Kurzbefehl → `POST /api/health/import` (HTTPS).

**Stand:** Server, App und Simulator sind getestet. Der Kurzbefehl selbst wurde **noch auf keinem iPhone** gebaut
oder ausgeführt. Es gibt deshalb bewusst keine Datei zum Herunterladen. Bezeichnungen in iOS können abweichen.
Welche Nährwerte YAZIO in welcher Version nach Apple Health schreibt, muss auf dem Gerät geprüft werden (Schritt 1);
die [Hilfeseite von YAZIO](https://help.yazio.com/hc/de/articles/360018833998-Yazio-und-Apple-Health) war beim Schreiben nicht abrufbar.

## 1. Werte prüfen und freigeben

1. YAZIO in Apple Health freigeben, nur für die gewünschten Werte.
2. Health → Durchsuchen → Ernährung → Protein → „Alle Daten anzeigen“. Steht bei den Einträgen YAZIO als Quelle?
3. Dasselbe für Energie, Kohlenhydrate, Fett und Ballaststoffe.
4. Was fehlt oder nicht eindeutig von YAZIO kommt: weglassen und in LiLief von Hand eintragen (Wochenbericht → Tag antippen).

## 2. Zugang anlegen

LiLief → Menü → „Gesundheit und KI“ → „Verbindung hinzufügen“ → Werte wählen → „Zugang erstellen“ → kopieren.
Der Zugang wird einmal gezeigt, kann nur schreiben, nur die gewählten Werte, und läuft nach 180 Tagen ab.

Er steht danach im Kurzbefehl. **Diesen Kurzbefehl nie teilen** und keinen iCloud-Link davon erstellen.

## 3. Kurzbefehl bauen

Für heute und die drei Tage davor je ein Durchlauf. So kommen spätere Korrekturen in YAZIO nach.

| # | Aktion | Einstellung |
|---|---|---|
| 1 | Datum | Aktuelles Datum, als Variable `Jetzt` |
| 2 | Wiederholen (4-mal) | Tag = `Jetzt` minus (Index − 1) Tage |
| 3 | Datum formatieren | Eigenes Format `yyyy-MM-dd` → `local_date` |
| 4 | Health-Messungen suchen: Protein | Startdatum = dieser Tag, **Quelle = YAZIO** |
| 5 | Statistik berechnen | Summe. Vorher „Wenn Messungen vorhanden“, sonst den Schlüssel weglassen |
| 6 | Wie 4–5 für Energie usw. | Einheit kcal bzw. g fest einstellen |
| 7 | Gewicht (optional) | Sortiert nach Startdatum, neuestes zuerst, höchstens 1 |
| 8 | Wörterbuch | siehe Paket unten; Werte als **Zahl**, nicht als Text |
| 9 | Zur Liste `days` hinzufügen | nur, wenn mindestens ein Wert da ist |
| 10 | Inhalte von URL abrufen | `POST https://<deine-domain>/api/health/import`, Header `Authorization: Bearer <Zugang>`, Body JSON |
| 11 | Mitteilung (während der Einrichtung) | Antwort anzeigen |

Regeln, die der Kurzbefehl einhalten muss:

- **Keine Daten heißt: Schlüssel weglassen.** Nie 0 senden. Auch eine fehlende Berechtigung sieht aus wie „keine Daten“.
- **Schritte** nur, wenn iOS den Tageswert über iPhone und Watch zusammengefasst liefert (Gruppieren nach Tag) und er mit der Health-App übereinstimmt. Rohwerte nie summieren. Sonst weglassen.
- **Schlaf** nur echte Schlafzeit ohne Überlappung, zum Datum des Aufwachens. Schlafphasen und Gesamtschlaf nie zusammen addieren, „im Bett“ und „wach“ zählen nicht. Lässt sich das im Kurzbefehl nicht sicher bauen: weglassen und von Hand eintragen.
- `nutrition_status` bleibt `unknown`. Ob ein Tag vollständig ist, bestätigst du in LiLief.

`backend/scripts/healthPayload.js` setzt genau diese Regeln um und ist die getestete Referenz.

### Paket

```json
{
  "schema_version": 1,
  "source": "apple_health",
  "timezone": "Europe/Berlin",
  "observed_at": "2027-01-05T20:15:00+01:00",
  "days": [
    {
      "local_date": "2027-01-05",
      "nutrition_status": "unknown",
      "values": { "energy_kcal": 1340, "protein_g": 158, "steps": 7840, "sleep_min": 423 }
    }
  ]
}
```

Erlaubte Werte und fachliche Obergrenzen (gegen Einheitenfehler, keine Empfehlung): `energy_kcal` 15000,
`protein_g` 800, `carbs_g` 2000, `fat_g` 1000, `fiber_g` 300, `weight_kg` 400, `waist_cm` 300, `steps` 200000 (ganzzahlig),
`sleep_min` 1440. Höchstens vier Tage je Paket, höchstens 16 kB, 60 Pakete je 15 Minuten.

## 4. Erst von Hand, dann automatisch

1. Kurzbefehl von Hand starten und Antwort lesen, z. B. `{"accepted":4,"unchanged":0,"stale":0}`.
2. Noch einmal starten: es darf nichts doppelt zählen.
3. LiLief → Heute → „Tageswerte“ mit YAZIO und Health vergleichen.
4. Erst dann in Kurzbefehle eine [Automation](https://support.apple.com/guide/shortcuts/add-automations-apdfbdbd7123/ios) „Tageszeit“ anlegen, ohne Nachfrage ausführen.

Health-Daten sind bei gesperrtem iPhone geschützt. Ob die Automation dann Werte liefert, gehört zur Geräteabnahme.
Eine Uhrzeit, zu der du das iPhone ohnehin benutzt, ist die sichere Wahl.

## 5. Ohne iPhone testen: Simulator

```bash
# Paket nur ansehen
npm run simulate:health -w backend -- --dry-run

# Gegen einen lokalen Server; Zugang aus Schritt 2
HEALTH_IMPORT_TOKEN=… npm run simulate:health -w backend
HEALTH_IMPORT_TOKEN=… npm run simulate:health -w backend -- --protein 164   # Korrektur
```

Der Simulator nutzt erfundene Werte und sendet nur an `localhost`.

## 6. Fehlersuche

| Antwort | Ursache | Lösung |
|---|---|---|
| 401 | Zugang falsch, abgelaufen oder widerrufen | Neue Verbindung anlegen, alte widerrufen |
| 403 `metric not allowed` | Wert ist nicht freigegeben | Verbindung mit diesem Wert neu anlegen |
| 403 `https required` | Adresse beginnt mit `http://` | `https://` eintragen |
| 409 | Gleicher `observed_at`, anderer Wert | Kurzbefehl neu starten (`Jetzt` muss die echte Zeit sein) |
| 422 | Feld falsch; `details` nennt den Pfad | Meist Zahl als Text, Einheit falsch oder Datum in der Zukunft |
| 429 | Zu viele Pakete | 15 Minuten warten |
| 503 | Import auf dem Server ausgeschaltet | `FEATURE_HEALTH_IMPORT` prüfen |
| 200, aber `stale` | Älteres Paket kam später an | Nichts tun, der neuere Wert bleibt |
| 200, App zeigt anderen Wert | Dein eigener Eintrag geht vor | Feld im Tag leeren, dann gilt der Import |

Bei jedem Fehler wird das ganze Paket abgelehnt, nie ein Teil gespeichert.

## 7. Geräteabnahme (offen)

Mit Datum, iOS- und YAZIO-Version ausfüllen. Keine echten Werte hier eintragen, nur „stimmt“ oder „stimmt nicht“.

- [ ] Welche Nährwerte stehen in Health mit Quelle YAZIO?
- [ ] Protein und Energie in YAZIO, Health und LiLief gleich
- [ ] Mahlzeit in YAZIO nachträglich ändern → nächster Lauf korrigiert LiLief
- [ ] Zweiter Lauf zählt nichts doppelt
- [ ] Ohne Health-Berechtigung: Wert fehlt, keine 0
- [ ] Automation bei gesperrtem iPhone
- [ ] Ohne Netz: Fehler sichtbar, nächster Lauf holt die Tage nach
- [ ] Schritte stimmen mit der Health-App überein, sonst entfernt
- [ ] Verbindung widerrufen → Kurzbefehl bekommt 401
