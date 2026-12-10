# Funktionsbeschreibung Multitalent-Regler (Zusammenfassung)

Zusammenfassung der Seiten 44–46 der offiziellen "Funktionsbeschreibung vom Multitalent-Regler"
(IDM-Energiesysteme GmbH, A-9971 Matrei in Osttirol) - in eigenen Worten, als Arbeitsgrundlage für
die Datenblock-Definitionen in diesem Repo, kein Ersatz für die Originalanleitung. Quelle: von
Klaus bereitgestellte Scans der Originalseiten.

## Heizkreise

Je nach Anlagenschema laufen Heizkreise als **Pumpenheizkreis** (Temperaturregelung nur über
Ein-/Ausschalten der Wärmepumpe, größere Temperaturschwankungen) oder als **Mischerkreis**
(empfohlen - Regelung über einen Mischer, kleinere Schwankungen).

Betriebsarten je Heizkreis: nach Heizprogramm (bis zu 3 Heizzeiten/Tag, Standard 06:00-22:00 Uhr),
Dauer-Nennbetrieb (Standard 20°C), Dauer-Sparbetrieb (Standard 16°C), aus (nur Frostschutz aktiv),
Konstanttemperaturbetrieb. Deckt sich mit der bereits im Adapter dokumentierten Enum für
`betrieb_A`/`betrieb_B`/`Betrieb_C`/`Betrieb_D` (siehe [`lib/datablocks/README.md`](../lib/datablocks/README.md))
- dort kommt als sechster Wert noch "Kühlen" dazu, der in dieser Funktionsbeschreibung nicht
erwähnt wird (vermutlich eine spätere Erweiterung).

### Kennlinie

Die Soll-Vorlauftemperatur ergibt sich aus der Außentemperatur und der eingestellten
**Steilheit der Kennlinie** (2-25): je höher die Steilheit, desto stärker steigt die
Vorlauftemperatur bei sinkender Außentemperatur.

![Kennlinie Heizkreis](images/kennlinie-heizkreis.png)

### Raumtemperatureinfluss

Bei aktiviertem Raumtemperatureinfluss wird die Soll-Vorlauftemperatur nachjustiert: Raum zu
kalt → höher, Raum zu warm → niedriger. Die Stärke der Korrektur hängt von der Steilheit der
Kennlinie und einem einstellbaren Anteil ab (10%-150%, entspricht Faktor 0,1-1,5 für die
Raumtemperaturabweichung).

### Schnellabsenkung

Beim Übergang vom Nennbetrieb in den Sparbetrieb wird die Heizkreispumpe für einige Stunden
ausgeschaltet. Wie lange, ergibt sich aus dem eingestellten **Absenkfaktor** und der aktuellen
**Außentemperatur**:

| Absenkfaktor | -10°C | -5°C | 0°C | 5°C | 10°C | 15°C |
| ------------ | ----- | ---- | --- | --- | ---- | ---- |
| 5            | 0     | 75   | 150 | 225 | 300  | 375  |
| 11           | 0     | 165  | 330 | 495 | 660  | 825  |
| 13           | 0     | 195  | 390 | 585 | 780  | 900  |
| 15           | 0     | 225  | 450 | 675 | 900  | 900  |

(Absenkzeit in Minuten, nach oben auf 900 gedeckelt.) Wichtig für unsere Datenblock-Definitionen:
der **Absenkfaktor** scheint laut dieser Tabelle nur die vier diskreten Werte 5/11/13/15
anzunehmen, ist bei uns aber aktuell als `writable: false` ohne `min`/`max` modelliert (Funktion
50/51/80/81 für Heizkreis A/B/C/D, siehe [`lib/datablocks/README.md`](../lib/datablocks/README.md)).

Die `Schnellabsenkung`-Felder selbst (Funktion 52/53/70/71 für Heizkreis A/B/C/D) sind laut Klaus
am echten Gerät tatsächlich schreibbar - wir haben sie in den Datenblock-Definitionen aber bewusst
als `writable: false` modelliert, um einen versehentlichen Schreibzugriff während eines laufenden
Nennbetrieb→Sparbetrieb-Übergangs zu verhindern (nicht, weil das Gerät den Schreibzugriff ablehnen
würde). Das ist jetzt auch so markiert: `locked: true` plus `lockedReason` in den jeweiligen
Feld-Definitionen (siehe [`lib/datablocks/README.md`](../lib/datablocks/README.md) für die
Konvention) - zur Abgrenzung von den vielen anderen `writable: false`-Feldern, bei denen einfach
noch nicht bestätigt ist, ob ein Schreibzugriff überhaupt ankäme. Der Absenkfaktor-Teil ist
inzwischen hardwareseitig bestätigt (siehe unten) - was genau beim Schreiben von Schnellabsenkung
selbst passieren würde, ist (abgesehen von Klaus' Aussage zur grundsätzlichen Schreibbarkeit) noch
nicht am lebenden Gerät beobachtet, dafür müsste man einen tatsächlichen
Nennbetrieb→Sparbetrieb-Übergang begleiten.

### Sollwertbildung

Die Soll-Vorlauftemperatur ergibt sich aus: gedämpfter Außentemperatur, Steilheit der Kennlinie,
eingestellter Raumtemperatur, Maximal-/Minimaltemperaturbegrenzung und ggf. Raumeinfluss. Nach
oben begrenzt durch die Maximaltemperatur des jeweiligen Heizkreises, während der
Nennbetriebszeit nach unten durch dessen Minimaltemperatur.

## Einschaltbedingungen für die Wärmepumpe

**Wärmepumpenfreigabe** (generelle Voraussetzung): Außentemperatur über der eingestellten
Ausschalttemperatur, keine Sperrzeit, keine Druckschalterstörung, keine Thermorelaisstörung.

Zuschaltung für die Raumheizung erfolgt bei Bedarf - innerhalb einer Speicherladezeit sofort,
außerhalb verzögert um die eingestellte Zuschaltzeit (jeweils nur wenn "automatische
WP-Zuschaltung" aktiv ist). Zuschaltung für die Speicherladung nur, wenn die Speichertemperatur
unter 46°C **und** unter dem eingestellten Warmwasser-Sollwert liegt.

## Ausschaltbedingungen für die Wärmepumpe

Raumheizungsbetrieb: Laufzeit größer als Mindestlaufzeit, oder Rücklauftemperatur um die halbe
Schaltdifferenz über der Soll-Vorlauftemperatur. Speicherladebetrieb: Speichertemperatur 10K über
der Warmwasser-Zapftemperatur, oder Speichertemperatur erreicht 55°C, oder
Maximaltemperaturbegrenzung greift.

**Sperrzeit**: bei Beginn einer eingestellten Sperrzeit wird die Wärmepumpe unabhängig vom
aktuellen Betriebszustand ausgeschaltet.

**Störungsabschaltung**: bei 3 Hochdruck-, Niederdruck- oder Thermorelaisabschaltungen innerhalb
von 24 Stunden wird die Wärmepumpe gesperrt und der Störmeldeausgang aktiviert (rote LED am
Bedienteil, zusätzliche Störmeldeleuchte bei mehrfachen Störungen). Quittierung durch
Aus-/Wiedereinschalten der Regelung.

## Bivalentbetrieb

Steuert die Zuschaltung einer 2. Wärmeerzeugerstufe:

- **Bivalent-Betriebsarten**: Aus / Alternativ (beide Stufen nie gleichzeitig - Stufe 1 wird
  gesperrt, Stufe 2 freigegeben) / Parallel (beide können gleichzeitig laufen, Stufe 2 wird bei
  Bedarf zusätzlich angesteuert).
- **Bivalent-Zuschaltkriterium**: außentemperaturabhängig (unter Bivalenzpunkt, z. B. < 0°C),
  soll-vorlauftemperaturabhängig (über Bivalenzpunkt, z. B. > 50°C), oder zeitverzögert (misst die
  Rücklauftemperaturänderung über 5 Minuten und berechnet, ob die geforderte Temperatur innerhalb
  der eingestellten Bivalenzzeit erreichbar ist - wenn nein, wird sofort zugeschaltet).
- **Bivalenzpunkt/Bivalenzzeit**: eine Temperatur (°C) bei den ersten beiden Kriterien, eine Zeit
  (Minuten) beim zeitverzögerten Kriterium.
- **Betriebsstundenausgleich**: nur bei zwei Wärmepumpen, Betriebsart Parallel + Kriterium
  zeitverzögert - die Wärmeerzeugerstufe mit weniger Betriebsstunden wird bevorzugt als Stufe 1
  angesteuert (da nur diese mit Heißgas-Wärmetauscher und drehzahlgeregelter Ladepumpe
  ausgestattet ist); kein Tausch bei laufenden Erzeugern.

Das deckt sich mit den Feldern, die wir in `S_H726100.json` als vermutete, aber noch nicht
hardwareseitig bestätigte Bivalenz-Kandidaten identifiziert haben (Block 0A) - diese
Funktionsbeschreibung gibt uns jetzt die erwartete Menüstruktur (3 Betriebsarten, 3
Zuschaltkriterien, Bivalenzpunkt/-zeit, Betriebsstundenausgleich) zum Abgleich, sobald Klaus die
Vorher-/Nachher-Scans vom Bedienteil durchgeführt hat.

## Sonderfunktionen

- **Bad-Sommerbetrieb**: Außentemperatur wird fix mit 7°C angenommen (Heizung bleibt in Betrieb);
  Raumeinfluss wirkungslos während dieser Zeit; muss manuell wieder ausgeschaltet werden.
- **Notbetrieb**: Heizkreispumpen, Plattentauscherpumpe, Speicherladepumpe und Wärmepumpe laufen,
  Mischer werden nicht angesteuert (müssen von Hand eingestellt werden); Druck-/Thermoschalter
  bleiben aktiv.
- **Estrich-Aufheizprogramm**: 3 Tage bei 25°C, dann täglich +5K bis zur eingestellten maximalen
  Vorlauftemperatur, 4 Tage bei Maximaltemperatur, dann täglich -5K zurück bis 25°C.
- **Präsenz-Funktion**: einmalige Änderung der Heizkreis-Betriebsart bis zum nächsten
  programmierten Wechsel, ohne das Heizprogramm selbst zu ändern.
- **Kontakt für externe Ansteuerung**: offener Telefonkontakt = normaler Programmbetrieb,
  geschlossen = je nach gewählter Funktion entweder Dauer-Nennbetrieb/Daueraktivierung
  (Betriebsartumschaltung) oder Wärmepumpen-Fernschaltung (WP immer an wenn freigegeben) -
  entspricht genau unserer bereits dokumentierten Enum für `telkontakt`
  (siehe [`lib/datablocks/README.md`](../lib/datablocks/README.md)): 0 = Betriebsartumschaltung,
  1 = direkte WP-Steuerung. Der dritte Enum-Wert (2 = Rundsteuerempfänger) entspricht der
  separat beschriebenen **Rundsteuersignal**-Funktion: bei geschlossenem Kontakt wird die
  Wärmepumpe gesperrt (Heizungspumpen laufen weiter), bei offenem normal angesteuert.
- **SMS-Fehlermeldungen**: optional per GSM-Modem im Störfall, separate Unterlagen.

## Live-Abgleich gegen Klaus' Anlage (S_H726100, Dezember 2026)

Klaus hat Fotos der Fachmann-Ebene seiner Anlage (Wärmepumpe, Bivalentbetrieb, Heizkreise,
Raumtemperatureinfluss, Schnellabsenkung, PID-Regelung) mit den aktuell im Adapter angezeigten
Werten verglichen:

- **Absenkfaktor**: Panel und ioBroker zeigen für alle vier Heizkreise A/B/C/D übereinstimmend
  5 - bestätigt Funktion 50/51/80/81 (siehe "Schnellabsenkung" oben) auf dieser Firmware direkt am
  Gerät, nicht nur über den Quellenabgleich von 2.2.5.
- **Schnellabsenkung** selbst zeigt aktuell bei allen vier Heizkreisen 0 (erwartet, da gerade kein
  Nennbetrieb→Sparbetrieb-Übergang läuft) - die eigentliche Bedeutung dieses Feldes bleibt offen,
  bis ein solcher Übergang tatsächlich beobachtet wird.
- **PID-Regelung**: die Panel-Seite zeigt Proportionalteil 20, Integralteil 35, Differentialteil
  10, Nachstellzeit 180, Vorhaltezeit 30, Deviation 100, Min. Drehzahl 2500 - exakt die Werte, die
  `S_H726100.json`s bereits vorhandene (aber bisher `function: -1`, also ohne bekannte
  Schreib-Register-Id) `PID.Proportional`/`PID.Integral`/`PID.Differential`/`PID.Nachstellzeit`/
  `PID.Vorhaltezeit`/`PID.Deviation`/`PID.minDrehzahl`-Felder in Block 08 liefern. Das bestätigt
  Byte-Position, Länge und Faktor dieser sieben Felder unabhängig vom Quellenabgleich und erhöht
  damit auch das Vertrauen in die umliegende Blockstruktur - inklusive der `Kuehlung-A`/`Kuehlung-B`-
  Felder und der noch unidentifizierten `padding3`/`padding4`/`padding5`-Positionen direkt davor
  (die weiterhin wahrscheinlichsten Kandidaten für eine Kühlung-B-Freigabe o. Ä.). Panel zeigt
  zusätzlich einen Wert "PID-out: 1728", für den wir noch kein Feld identifiziert haben - vermutlich
  ein live berechneter Reglerausgang eher in einem Sensor- als im Settings-Block.
- **Bivalentbetrieb**: bei Klaus auf "aus" (passt zu "beides gibt es in meiner Anlage nicht" aus
  einer früheren Rückfrage), mit Zuschaltkriterium "zeitverzögert" eingestellt - das Panel zeigt
  dafür "Bivalenzpunkt: 30 °C (Min)", also tatsächlich eine Zeit in Minuten, nicht Grad, genau wie
  oben beschrieben (das Feld zeigt je nach gewähltem Kriterium wahlweise eine Temperatur oder eine
  Zeit an).
- **max. Spreizung VL/RL** (Panel: 10 K): ein voller Block-Scan (03-0E) zeigte vier unbenannte
  Bytes, die zufällig alle genau 10 lasen (Block 04 Offset 23 sowie drei Positionen direkt vor den
  PID-Feldern in Block 08). Klaus hat testweise "max. Spreizung VL/RL" am Bedienteil auf 15
  gestellt und neu gescannt: nur die Stelle in Block 04 ist auf 15 mitgegangen, die drei
  Kandidaten in Block 08 blieben unverändert bei 10. Das bestätigt eindeutig Block 04 (das Feld,
  das bisher `padding2` hieß, direkt nach `Heizkreis-A.MischerVorhanden`) als
  `Waermepumpe.MaximaleSpreizung`. Zusätzliche, unabhängige Bestätigung: `idm701100.json` führt an
  exakt derselben Position (direkt nach `MischerVorhanden`) bereits seit dem 2.3.6-Fix genau diesen
  Namen, nur mit `function: -1`, weil die offizielle Funktions-Id 41 in dieser Datei schon durch
  `Waermepumpe.Ueberhoehung` belegt ist. Da `function` beim Schreiben die tatsächliche
  Register-Adresse auf dem Draht ist (`create_set_value_message()`), haben wir das Feld auch in
  `S_H726100.json` nur umbenannt (`function: -1`, `writable: false` bleibt) - ohne eine echte,
  bestätigte Funktions-Id für diese Firmware-Generation wäre ein Schreibversuch ein Schuss ins
  Blaue, der im schlimmsten Fall ein ganz anderes Register träfe. Die drei Kandidaten in Block 08
  bleiben weiterhin unidentifiziert.
- **Abgleich gegen makkis Original-Referenzdaten** (`idm712-datatype.txt`, `idm750_Datatypes.xlsx` -
  beide von Klaus erneut geteilt, speziell um die 23 Felder des Schreib-Lern-Presets
  `heizkreis-bcd-kuehlung` zu prüfen): für Heizkreis-B und Kühlung-A/B - die einzigen Kreise, die
  makkis Original-Dokumentation überhaupt kennt (kein Heizkreis C/D darin) - stimmen
  `idm712100.json` und `idm750100.json` an jeder der 23 Stellen exakt mit Funktions-Id, Block,
  Länge und Faktor überein, keine einzige Abweichung.
  - **Wichtiger Fund, der die ursprüngliche "Kühlung-B.Freigabe"-Kandidaten-Hypothese für die drei
    Block-08-Bytes oben widerlegt**: Funktion 70 ist auf der GESAMTEN neueren Firmware-Generation
    (`S_H726100`, `idm750100`, `EVR752101` - alle drei stimmen überein) bereits real vergeben, und
    zwar für `Heizkreis-C.Schnellabsenkung` - Teil eines sauberen, durchgehenden Blocks 68-101, mit
    dem diese Generation ihre komplette Heizkreis-C/D-Erweiterung organisiert. Diese drei Dateien
    definieren zusätzlich firmwareweit **keine einzige** `Kuehlung-*`-Funktion mehr (0 Treffer) -
    ein starkes Indiz, dass diese Produktlinie aktive Kühlung gar nicht mehr unterstützt, statt sie
    nur nicht dokumentiert zu haben. Der Schreib-Lern-Preset-Code hatte diesen Fund nicht selbst
    erkannt, weil er beim Prüfen "ist Funktion 70 schon vergeben?" nur schreibbare Felder innerhalb
    des eigenen Heizkreis-B/C/D-/Kühlung-A/B-Suchmusters zählte - `Heizkreis-C.Schnellabsenkung` ist
    aber nicht schreibbar und fiel so durchs Raster. Behoben: der Kandidat wurde aus dem Preset
    entfernt (jetzt 23 statt 24 Felder); eine zukünftige Kandidaten-Idee muss künftig gegen JEDE in
    der Firmware vergebene Funktions-Id geprüft werden, nicht nur gegen das eigene Suchmuster.
  - **Kleinerer, unkritischer Nebenfund** (rein lesend, betrifft nicht Klaus' eigene `S_H726100`):
    `idm750100.json`/`EVR752101.json` ordnen Funktion 34 (`Heizkreis-B.RaumeinflussAuf`) Block 04
    statt Block 05 zu - sowohl makkis Originaldaten als auch `S_H726100.json` selbst sind sich einig,
    dass es Block 05 sein sollte. Da Schreibvorgänge nur über die Funktions-Id adressieren (nie über
    die Blocknummer), hat das keinerlei Schreibrisiko; es könnte aber bedeuten, dass dieses eine
    Feld bei `idm750100`/`EVR752101` falsch decodiert wird (unbestätigt, da für beide Firmwares
    bisher keine Live-Hardware zur Verfügung steht - siehe README-Tabelle).
- **Raumeinfluss / Anteil Raumeinfluss** (Dezember 2026, neue Fotos + ioBroker-Objektbaum von
  Klaus): beide Felder sind laut Klaus "am Bedienteil einstellbar" und damit am echten Gerät
  wirklich schreibbar - bestätigt durch exakten Live-Abgleich an Heizkreis A: Panel zeigt
  "Raumeinfluss: aus" / "Anteil: 45%", der ioBroker-Objektbaum zur selben Zeit
  `Heizkreis-A.Raumeinfluss = 0` / `Heizkreis-A.AnteilRaumeinfluss = 45`. Beide Felder sind jetzt
  `writable: true` (Raumeinfluss: `min`/`max` 0/1 als einfacher Schalter; AnteilRaumeinfluss:
  `min`/`max` 10/150, passend zur oben dokumentierten 10%-150%-Tabelle) für alle vier Heizkreise
  auf jeder Firmware, die sie kennt. Das Schreib-Lern-Preset `heizkreis-bcd-kuehlung` nimmt die
  neuen Heizkreis-B/C/D-Felder automatisch mit auf (23 → 29 Felder), ganz ohne Code-Änderung am
  Preset selbst - es baut sich ja aus dem, was die verbundene Firmware gerade als schreibbar
  deklariert.
- **Raumeinfluss von / Raumeinfluss auf** (dieselben Fotos): diese beiden Felder sind entgegen
  unserer ursprünglichen Annahme **keine Temperatur-Schwellwerte**, sondern ein
  Quelle-/Ziel-Auswahlfeld: "Raumeinfluss von" wählt, woher die Raumtemperatur für diesen Kreis
  kommt ("kein Raumfühler" / "vom Raumgerät" / "vom Bediengerät"), "Raumeinfluss auf" wählt,
  auf welche(n) Heizkreis(e) dieser Fühler wirken soll (für das A/B-Paar: "kein Einfluss" /
  "Heizkreis A" / "Heizkreis B" / "Heizkreis A und B"; für das C/D-Paar entsprechend mit C/D -
  von Klaus bestätigt). Der erste Abgleich sah nach einer Vertauschung bei Heizkreis C/D aus,
  war aber schlicht eine falsche Rate unsererseits bei der Reihenfolge der Enum-Werte - mit allen
  vier Datenpunkten zusammen (Klaus' Rückfrage "Fotos und ioBroker sollten übereinstimmen!" war
  der richtige Hinweis) löst sich das widerspruchsfrei auf zu **0 = vom Bediengerät, 1 = vom
  Raumgerät, 2 = kein Raumfühler** (Heizkreis A: "vom Raumgerät" → 1; Heizkreis B und D: "kein
  Raumfühler" → 2 bei beiden übereinstimmend; Heizkreis C: "vom Bediengerät" → 0 - keine einzige
  Abweichung). `RaumeinflussVon` ist jetzt entsprechend `writable: true` mit `min`/`max` 0/2 (siehe
  [`lib/datablocks/README.md`](../lib/datablocks/README.md) für die Enum-Dokumentation).

  `RaumeinflussAuf` ist noch offen: alle bisher beobachteten Live-Werte lesen `0` - sowohl dort,
  wo "kein Einfluss" eingestellt ist (Heizkreis B, C), als auch dort, wo ein Kreis auf sich selbst
  wirkt (Heizkreis A → "Einfluss auf: Heizkreis A" = 0, Heizkreis D → "Einfluss auf: Heizkreis D"
  = 0) - passt zur Arbeitshypothese "0 = keine Querschaltung konfiguriert", ist aber erst bestätigt,
  sobald ein Kreis auf die Kombi-Option ("Heizkreis A und B" bzw. "Heizkreis C und D") steht und
  der dann gelesene Rohwert bekannt ist. Bleibt bis dahin `writable: false`.
