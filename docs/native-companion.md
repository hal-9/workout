# Native iOS-Begleit-App (Entwurf, nicht gebaut)

Die PWA bleibt das Produkt. Eine Begleit-App lohnt sich nur, wenn der Kurzbefehl im Alltag nicht reicht.
Im Repository gibt es kein iOS-Projekt. Fertig und getestet ist nur, was ohne Gerät geht: der Datenvertrag,
die Aufbereitung der Rohwerte (`backend/scripts/healthPayload.js`) und der Server.

## Umfang

Tageswerte aus HealthKit lesen und an LiLief senden. Kein Training, keine zweite Oberfläche, kein Zurückschreiben nach Health.

## Datenfluss

```
HealthKit ──► Rohproben ──► Aufbereitung ──► Paket (schema_version 1) ──► POST /api/health/import
 (nur lesen)                Regeln wie in healthPayload.js                 Bearer-Zugang, nur Schreiben
```

- Statistikabfragen je Tag für Schritte (HealthKit fasst iPhone und Watch zusammen).
- Ernährung nur aus der gewählten Quelle, Schlafintervalle verschmolzen, Datum des Aufwachens.
- Immer heute plus drei Tage. Damit braucht es keinen eigenen Änderungsspeicher auf dem Server.
- Der Zugang liegt im Schlüsselbund, nur auf diesem Gerät, nie in Logs oder Adressen.

## Berechtigungen

| HealthKit-Typ | Wert | Zugriff | Ohne Freigabe |
|---|---|---|---|
| dietaryEnergyConsumed | `energy_kcal` | lesen | Schlüssel fehlt |
| dietaryProtein | `protein_g` | lesen | Schlüssel fehlt |
| dietaryCarbohydrates, dietaryFatTotal, dietaryFiber | `carbs_g`, `fat_g`, `fiber_g` | lesen, einzeln wählbar | Schlüssel fehlt |
| bodyMass | `weight_kg` | lesen | Schlüssel fehlt |
| waistCircumference | `waist_cm` | lesen | Schlüssel fehlt |
| stepCount | `steps` | lesen | Schlüssel fehlt |
| sleepAnalysis | `sleep_min` | lesen | Schlüssel fehlt |

HealthKit sagt einer App nicht, ob das Lesen abgelehnt wurde. „Keine Daten“ und „abgelehnt“ werden deshalb gleich behandelt:
nichts senden, nie 0. Abgefragt wird nur, was in der LiLief-Verbindung freigegeben ist.

## Kurzbefehl ablösen, ohne doppelt zu zählen

Beide Wege nutzen `source: "apple_health"`. Der Server hält je Konto, Tag, Wert und Quelle genau eine Zeile und ersetzt sie
nach `observed_at`. Selbst wenn beide laufen, wird nichts addiert. Reihenfolge:

1. In LiLief eine eigene Verbindung für die App anlegen.
2. Einen Lauf vergleichen.
3. Automation in Kurzbefehle ausschalten.
4. Alte Verbindung widerrufen.

## Offline und Konflikte

- Nicht das Paket aufheben, sondern beim nächsten Lauf neu lesen. Das neueste Paket enthält immer den ganzen Stand.
- Länger als drei Tage ohne Netz: ältere Tage fehlen und werden nicht erfunden. Von Hand nachtragen.
- 401: nicht wiederholen, um neue Verbindung bitten. 429 und 5xx: später erneut. 409: neu lesen. 422: anzeigen, nicht wiederholen.
- Eigene Einträge in LiLief gehen immer vor.

## Getestet ohne Gerät

`backend/test/healthPayload.test.js`: lokale Tagesgrenzen samt Zeitumstellung, Quellenfilter, fehlende Freigabe,
Schlafüberlappung, letztes Gewicht, vom Server-Schema akzeptiert.
`backend/test/health.test.js`: Wiederholung, Korrektur, veraltete Pakete, Konflikt, Rechte, Widerruf.

## Testplan für Geräte (alles offen)

- [ ] Alle Freigaben an, einzeln aus, alle aus
- [ ] Schritte mit iPhone und Watch gegen die Health-App
- [ ] Nacht über Mitternacht, Mittagsschlaf, zwei Schlafquellen
- [ ] Zeitzonenwechsel und Zeitumstellung
- [ ] Hintergrundlauf bei gesperrtem Gerät und im Stromsparmodus
- [ ] Umstieg vom Kurzbefehl wie oben, Werte vorher und nachher gleich
- [ ] Zugang widerrufen, App neu installieren

Offen und bewusst nicht begonnen: Xcode-Projekt, Apple-Entwicklerkonto, Signierung, Verteilung.
