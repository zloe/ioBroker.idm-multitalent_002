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
  - **Nachtrag (10. Dezember 2026) - der obige "kleinere Nebenfund" war die falsche Diagnose**: die
    Live-Differenzscans weiter unten haben inzwischen gezeigt, dass nicht `idm750100`/`EVR752101`
    falsch liegen, sondern `S_H726100.json` (und vier weitere Dateien) - siehe dort für die volle
    Auflösung.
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

  `RaumeinflussAuf` war anfangs auf allen vier Heizkreisen `writable: false`, weil die ersten
  gelesenen Rohwerte nicht zusammenpassten. Grund war kein Hardware-Rätsel, sondern eine falsche
  Byte-Zuordnung in `S_H726100.json` selbst: die Felder, die als `Heizkreis-B/C/D.RaumeinflussAuf`
  firmierten, lagen an Bytes, die sich bei keiner der vielen von Klaus live am Bedienteil
  vorgenommenen Änderungen je bewegt haben.

  Aufgelöst per Live-Differenzscan (10. Dezember 2026, Methode: vor/nach jeder gezielten
  Panel-Änderung ein voller Blockscan 03-0E, Rohdaten nach Abzug des 4-Byte-Antwort-Headers
  byteweise verglichen, `node tools/scan-tool.js diff <version> <block> <hexVorher> <hexNachher>`):
  jeder Heizkreis hat sein eigenes 1-Byte-Register direkt bei Block 04, mit identischer
  Codierung **0/1/2/3 = erste Option/zweite Option/Kombi/kein Einfluss** (Reihenfolge wie am
  Bedienteil: "A, B, A+B, kein Einfluss" bzw. "C, D, C+D, kein Einfluss"):

  - Heizkreis A: Byte 21 (Funktion 33) - war schon korrekt zugeordnet, keine Änderung nötig.
  - Heizkreis B: Byte 22 - stand in `S_H726100.json` bisher fälschlich als
    `Heizkreis-A.MischerVorhanden` (Funktion 42) drin; die bisherige `Heizkreis-B.RaumeinflussAuf`-
    Definition (Funktion 34, Block 05) hat sich dagegen in keinem Scan je bewegt und wurde daher
    ersatzlos stillgelegt. Interessant: `idm750100.json`/`EVR752101.json` hatten Funktion 34 schon
    immer korrekt direkt auf Block 04 liegen (siehe Nachtrag oben) - `S_H726100` war die Ausnahme.
  - Heizkreis C: Byte 45, Heizkreis D: Byte 46 - beide lagen bisher als ungenutztes "padding8"
    (2 Byte) vor; die alten `Heizkreis-C/D.RaumeinflussAuf`-Definitionen (Funktion 76/77, andere
    Byte-Position im selben Block) haben sich bei isolierten C- bzw. D-Tests nie bewegt und wurden
    ebenfalls stillgelegt. Die Funktions-Ids 76/77 wandern mit auf die jetzt live bestätigte
    Byte-Position, da sie schon vorher firmwareweit eindeutig für genau diesen Zweck reserviert
    waren.

  Dabei fiel noch eine Verriegelung auf, die Klaus selbst entdeckt hat: ein Heizkreis kann immer
  nur von EINER Quelle gleichzeitig als Ziel beansprucht werden. Als C auf "Ziel: D" gestellt
  wurde, sprang D's eigenes "Ziel: D" automatisch auf "kein Einfluss" zurück; als A wieder auf
  "Ziel: A" (nur sich selbst) gestellt wurde, sprang B's "Ziel: A+B" automatisch auf "Ziel: B"
  zurück. Beides unabhängig reproduziert, am A/B- wie am C/D-Paar.

  Die Byte-Zuordnung ist damit für alle vier Heizkreise bestätigt und in `S_H726100.json`
  korrigiert. `writable` bleibt vorerst trotzdem `false`: die Funktions-Id (nicht die
  Byte-Position) ist das, was der Adapter beim Schreiben tatsächlich anspricht, und wurde für
  diese drei korrigierten Felder noch nie live als Schreibpfad getestet (die Felder waren immer
  nur lesend über den Blockscan sichtbar). Bevor das auf `writable: true` umgestellt wird, muss
  das über den eingebauten Schreib-Lern-Mechanismus (Testwert schreiben, per Scan verifizieren,
  zurücksetzen) noch verifiziert werden - offener Folgeschritt.

  **Nachtrag (13. Dezember 2026) - `Heizkreis-C/D.Raumeinfluss` (Funktion 78/79) selbst, nicht zu
  verwechseln mit `RaumeinflussAuf` oben:** Klaus' erster Schreib-Lern-Lauf auf Heizkreis C/D nach
  dem Header-Strip-Fix (siehe `idm-session.js`-Regressionstest) zeigte für beide Felder
  "no-effect" - keine Byte-Änderung irgendwo im kompletten Scan, obwohl Funktions-Id und
  Byte-Position (Offset 47/48 in Block 04) beide mit hoher Sicherheit korrekt sind: genau dieses
  Feld war eine der drei 2.4.13/2.4.15/2.4.18-"Korrekturen", die wegen des Header-Bugs revertiert
  wurden, und die damals bei Rohoffset 51/52 beobachtete Änderung entspricht nach Abzug des
  4-Byte-Headers exakt Offset 47/48 - der jetzigen, korrekten Position. Klaus hat die eigentliche
  Ursache selbst gefunden: ist weder `RaumeinflussVon` noch `RaumeinflussAuf` für den jeweiligen
  Heizkreis konfiguriert (beide auf "aus"/"kein Einfluss"), fällt `Raumeinfluss` firmwareseitig
  sofort wieder von "ein" auf "aus" zurück, bevor ein nachfolgender Scan es überhaupt sehen kann -
  kein Mapping-Fehler, sondern eine Sperre der Steuerung selbst. Kein Code-Fix nötig; Funktions-Id
  und Byte-Position bleiben unverändert.

  Der vollständige Schreib-Lern-Lauf vom selben Tag (23 von 24 getesteten Heizkreis-B/C/D-Feldern,
  siehe `lib/datablocks/confirmed/S_H726100.json`) bestätigt das: `Heizkreis-B.Raumeinfluss`
  (Funktion 22) zeigte dasselbe "no-effect"-Ergebnis wie C und D - konsistent mit Heizkreis B's
  eigenem, bereits oben dokumentiertem `RaumeinflussVon`-Wert "kein Raumfühler" zum Zeitpunkt des
  Tests. Jedes andere getestete Feld (Betriebsart, Konstant-/Maximal-/Minimal-/Spartemperatur,
  AnteilRaumeinfluss, RaumeinflussVon, Nenntemperatur, auf B wie auf C/D) kam sauber als
  "confirmed" zurück - die einzige Ausnahme im ganzen Lauf ist die plausibel erklärte
  `Raumeinfluss`-Selbstsperre selbst.

- **Kühlung A/B (13. Dezember 2026) - nicht folgenlos, Test auf den Sommer verschoben:** derselbe
  Lauf hat auch `Kuehlung-A.Freigabe`/`Schaltdifferenz`/`Minimaltemperatur` und
  `Kuehlung-B.Minimaltemperatur`/`Schaltdifferenz` getestet (bisher Teil von
  `heizkreis-bcd-kuehlung`, auf der Annahme, dass diese Kreise wie Heizkreis B/C/D physisch nicht
  vorhanden und damit gefahrlos zu testen sind). Die B-Felder kamen beide als "no-effect" zurück -
  plausibel dieselbe Firmware-Selbstsperre wie bei `Raumeinfluss` oben, da Kühlung B schlicht nicht
  existiert. Die A-Felder dagegen zeigten echte, nicht zurückgesetzte Kollisionen: der Test von
  `Kuehlung-A.Freigabe` (Funktion 45) traf `Heizung.SchichttrennplatteVorhanden` (Block 03,
  Funktion 55) - ein reales, bei Klaus tatsächlich vorhandenes Feld, das mangels `writable: true`
  nicht automatisch zurückgeschrieben werden konnte. Klaus hat danach von Hand am Bedienteil
  geprüft: Schichttrennplatte stimmt, kein bleibender Schaden. Seine Anlage kann ohnehin gar nicht
  kühlen (obwohl "Kühlen" als Betriebsart wählbar ist), und er hat am Bedienteil keinerlei
  Kühlungs-Einstellungen gefunden - es gibt also aktuell keine Live-Referenz, gegen die sich eine
  Korrektur verifizieren ließe.

  Verglichen mit `idm711100.json`/`idm712100.json` (gleiche Funktions-Ids 45/46/47/49/61/68/69 für
  dieselben Felder in allen drei Dateien - die Ids selbst passen also) fällt auf: `S_H726100.json`
  hat bei Block 08 Offset 3 ein zusätzliches, nie identifiziertes Padding-Byte, das es in den
  anderen beiden Dateien nicht gibt - dadurch rutscht ab `Kuehlung-A.Raumtemperatur` buchstäblich
  alles um genau 1 Byte nach hinten. Ein plausibler Kandidat für die Ursache, aber bewusst NICHT
  jetzt gefixt: der Lauf hat alle Kühlung-A-Felder direkt hintereinander getestet, und sobald das
  erste (`Freigabe`) nicht sauber zurückgesetzt werden konnte, könnten die Ergebnisse der
  nachfolgenden Felder (`Schaltdifferenz`, `Minimaltemperatur`) nur Folgeschaden dieses bereits
  kaputten Zustands sein, keine unabhängigen Messungen mehr. Deshalb aus dem "sicheren"
  `heizkreis-bcd-kuehlung`-Preset entfernt und als eigenes, deutlich als riskant markiertes
  `kuehlung-ab`-Preset abgetrennt - Klaus will das lieber im Sommer sauber (ein Feld nach dem
  anderen, mit vollem Vorher/Nachher-Scan wie bei RaumeinflussAuf) klären, wenn ein versehentlicher
  Nebeneffekt an der Heizung weniger ins Gewicht fällt.

  **Nachtrag (14. Dezember 2026) - Bestätigung durch IDM-Originalunterlagen:** Klaus hat zwei
  offizielle IDM-Dokumente besorgt - `TERRA-D-HGL_Montage_Nov2006.pdf` (Montageanleitung) und
  `TERRA-HGL_SW(H)(P)-Bedienung_Sep2007.pdf` (Bedienungsanleitung). Beide beschreiben ein anderes,
  älteres Wärmepumpenmodell (TERRA-D-HGL bzw. TERRA-HGL S/W(H)(P), Baujahr 2006/2007) als Klaus'
  eigenes TERRA130601/`S_H726100` - es handelt sich also nicht um ein Register- oder
  Funktions-Id-Datenblatt, sondern um Bedienteil-Dokumentation auf UI-Ebene. Beide Geräte laufen
  aber laut Deckblatt ausdrücklich "mit Multitalentregelung" - derselben Reglerfamilie, die der
  Adapter anspricht -, weshalb die begriffliche Übereinstimmung trotzdem aussagekräftig ist:

  - Abschnitt 20.1/20.2 ("Kühlfunktion einstellen") sagt wörtlich: "Für die Kühlfunktion ist ein
    Raumtemperatureinfluss erforderlich." Das deckt sich exakt mit dem oben dokumentierten Befund:
    ohne konfigurierten Raumfühler (RaumeinflussVon/RaumeinflussAuf) hat weder Heizkreis-Raumeinfluss
    noch Kühlung eine Wirkung - bei der Kühlfunktion ist das sogar explizit als Voraussetzung
    dokumentiert, nicht nur firmwareseitig beobachtet. Das erklärt zusätzlich, warum Klaus trotz
    wählbarer Betriebsart "Kühlen" am Bedienteil keine Kühlungs-Einstellungen findet: ohne
    Raumfühler für diesen Zweck zeigt das Menü die Kühlungs-Parameter vermutlich gar nicht erst an.
  - Das Glossar (Abschnitt 28) bestätigt Nenntemperatur, Spartemperatur, Konstanttemperatur,
    Heizkennlinie/Steilheit, Vorlauftemperatur, Raumeinfluss und Raumeinfluss-Anteil wortgleich mit
    den im Adapter verwendeten Statenamen - ein weiterer Beleg für die Stabilität der Begriffe über
    Firmware-Generationen hinweg.
  - Die Relais-Liste (Abschnitt 25, "Zustand der Relais/Triac") bestätigt Relais 1 =
    Sole-/Grundwasserpumpe, Relais 2 = Wärmepumpenstufe 1, Triac 3 = Pumpe Heizkreis A und
    insbesondere Relais 9 = Kühlventil - exakt passend zu `Status.Relais01-SolePumpe`,
    `Status.Relais02-WP-Stufe-1`, `Status.Triac3-Pumpe-HK-A` und `Status.Relais09-Kuehlventil` in
    `S_H726100.json`. Die Relais-Nummerierung ist damit seit mindestens 2007 stabil geblieben - ein
    nützlicher zusätzlicher Cross-Check, unabhängig von der Kühlungsfrage.
  - Auffällig: diese ältere Generation kennt laut Bedienungsanleitung zusätzlich zur
    Heizkreis-eigenen Kühlfunktion ("Kühlfunktion Heizkreis A: freigegeben", Schaltdifferenz,
    gewünschte Kühltemperatur) noch eine übergeordnete "Kühlfunktion allgemein" mit
    "Direktkühlung: freigegeben" und einer "Zuschaltzeit Wärmepumpe" (Startverzögerung). Ob dafür
    in `S_H726100.json` eine eigene, bisher nicht identifizierte Funktion existiert, ist offen -
    kein Handlungsbedarf jetzt, aber ein möglicher Ansatzpunkt für den für den Sommer geplanten,
    sauberen Kühlungs-Test.

  Kein Code wurde aufgrund dieses Nachtrags geändert - die Dokumente bestätigen nur bereits
  gezogene Schlüsse bzw. liefern zusätzlichen Kontext für den noch offenen Kühlungs-Test im
  Sommer. Die PDFs selbst liegen nur bei Klaus lokal (IDM-Originalunterlagen, nicht Teil dieses
  Repos).

- **Nachtrag (23. Dezember 2026) - `RaumeinflussAuf` teilweise aufgelöst, und eine eigene frühere
  Notiz korrigiert:** `lib/datablocks/README.md` behauptete bisher, jeder bisher gesehene
  Live-Datenpunkt für `RaumeinflussAuf` habe Rohwert 0 gezeigt, egal ob am Bedienteil "kein
  Einfluss" oder der Kreis selbst eingestellt war - das hat sich bei genauerem Nachprüfen als
  falsch herausgestellt. Klaus hat jetzt vier konkrete Datenpunkte: Heizkreis A steht auf "Ziel:
  A" und zeigt Rohwert 0; Heizkreis B, C und D stehen alle auf "kein Einfluss" und zeigen
  übereinstimmend Rohwert 3 - passend dazu, dass genau diese drei Kreise auch bei
  `RaumeinflussVon` schon als "kein Raumfühler" bestätigt sind (kein physischer Raumfühler
  zugeordnet, also konsequenterweise auch kein Ziel für dessen Einfluss). Damit sind 0 = eigener
  Kreis und 3 = kein Einfluss bestätigt und als `states`-Zuordnung in allen Datenblock-Dateien
  hinterlegt. Klaus vermutet zusätzlich 1 = der jeweils andere Kreis des Paares, 2 = beide Kreise
  gemeinsam - plausibel (die Lücke zwischen den jetzt bestätigten Randwerten 0 und 3), aber ohne
  eigenen Live-Datenpunkt, deshalb bewusst nicht in `states` übernommen. `writable` bleibt `false`,
  bis auch das geklärt ist.
